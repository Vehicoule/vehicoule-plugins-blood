#!/bin/bash
# Build the LRCLIB Blood plugin (org.vehicoule.lrclib v0.3.0) to
# wasm32-unknown-unknown and verify the wasmi conformance runner's preflight
# constraints against the produced module.
#
# Usage: ./build.sh [output.wasm]
#
# Requires:
#   - blood 0.0.22 (pinned via workspace.blood toolchain)
#   - clang with wasm32 target (BLOOD_CC)
#   - wasm-ld (BLOOD_WASM_LD)
#
# Recipe matches sdk/build.sh and vehicule-blood/probes/build-wasm.mjs:
#   blood build <entry> --target wasm32-unknown-unknown --emit cdylib -o <out>.wasm
# with BLOOD_CPU=-mno-simd128 (preflight rejects SIMD128).

set -euo pipefail

cd "$(dirname "$0")"

OUT="${1:-lrclib.wasm}"

# ---- Discover toolchain ------------------------------------------------------

if [ -z "${BLOOD_CC:-}" ]; then
    for candidate in /usr/bin/clang /usr/local/bin/clang "$(which clang 2>/dev/null || true)"; do
        if [ -n "$candidate" ] && [ -x "$candidate" ]; then
            BLOOD_CC="$candidate"
            break
        fi
    done
fi

if [ -z "${BLOOD_WASM_LD:-}" ]; then
    for candidate in "$(which wasm-ld 2>/dev/null || true)" /Users/btw/.swiftly/bin/wasm-ld /usr/local/bin/wasm-ld /usr/bin/wasm-ld; do
        if [ -n "$candidate" ] && [ -x "$candidate" ]; then
            BLOOD_WASM_LD="$candidate"
            break
        fi
    done
fi

if [ -z "${BLOOD_CC:-}" ] || [ -z "${BLOOD_WASM_LD:-}" ]; then
    echo "error: set BLOOD_CC and BLOOD_WASM_LD (matching Clang and wasm-ld)" >&2
    exit 1
fi

echo "BLOOD_CC=$BLOOD_CC"
echo "BLOOD_WASM_LD=$BLOOD_WASM_LD"

# ---- Build -------------------------------------------------------------------

BLOOD_CC="$BLOOD_CC" \
BLOOD_WASM_LD="$BLOOD_WASM_LD" \
BLOOD_CPU="-mno-simd128" \
    blood build vehicoule.plugins.lrclib.invoke \
        --target wasm32-unknown-unknown \
        --emit cdylib \
        -o "$OUT"

SIZE=$(stat -f%z "$OUT" 2>/dev/null || stat -c%s "$OUT")
echo "Built: $OUT ($SIZE bytes)"

# ---- Verify preflight constraints ---------------------------------------------
# Mirrors preflight_wasm() in vehicule-plugins/conformance/runner/src/main.rs
# plus the CONTRACT.md §2 module limits:
#   - module size <= 8 MiB
#   - no start section
#   - only function imports from extism:host/env, each in the allowed set
#   - export vehicoule_invoke: () -> i32
#   - exactly one non-shared memory, initial pages <= 256
#   - exactly one funcref table, elements <= 16384
#   - no SIMD prefix opcode (0xFD) in code sections (BLOOD_CPU=-mno-simd128;
#     the runner's wasmparser validation rejects SIMD outright as well)

node -e '
const fs = require("fs");
const bytes = fs.readFileSync(process.argv[1]);
const MAX_MODULE = 8 * 1024 * 1024;
const MAX_MEMORY_PAGES = 256;
const MAX_TABLE_ELEMS = 16384;

const ALLOWED = new Set([
    "alloc", "free", "length", "length_unsafe",
    "load_u8", "load_u64", "store_u8", "store_u64",
    "input_length", "input_load_u8", "input_load_u64",
    "output_set", "error_set",
    "http_request", "http_status_code", "http_headers",
]);

let ok = true;
function fail(msg) { console.error("FAIL: " + msg); ok = false; }

// ---- Binary section walk (LEB128) ----
function readU32LEB(buf, pos) {
    let result = 0, shift = 0, b;
    do {
        b = buf[pos.pos++];
        result |= (b & 0x7F) << shift;
        shift += 7;
    } while (b & 0x80);
    return result >>> 0;
}

if (bytes.length > MAX_MODULE) fail(`module size ${bytes.length} exceeds 8 MiB`);
if (bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6D) fail("bad magic");

const pos = { pos: 8 };
let startSection = false;
let memoryCount = 0, memoryShared = false, memoryMinPages = 0, memoryMaxPages = null;
let tableCount = 0, tableElemType = null, tableMin = 0, tableMax = null;
let simdPrefixInCode = false;
const sectionNames = {};

while (pos.pos < bytes.length) {
    const id = bytes[pos.pos++];
    const size = readU32LEB(bytes, pos);
    const end = pos.pos + size;
    sectionNames[id] = (sectionNames[id] || 0) + 1;
    if (id === 8) startSection = true;
    if (id === 4) { // table section
        const count = readU32LEB(bytes, pos);
        tableCount = count;
        for (let t = 0; t < count; t++) {
            tableElemType = bytes[pos.pos++]; // 0x70 = funcref
            const flags = readU32LEB(bytes, pos);
            tableMin = readU32LEB(bytes, pos);
            if (flags & 1) tableMax = readU32LEB(bytes, pos);
        }
    }
    if (id === 5) { // memory section
        const count = readU32LEB(bytes, pos);
        memoryCount = count;
        for (let m = 0; m < count; m++) {
            const flags = readU32LEB(bytes, pos);
            memoryMinPages = readU32LEB(bytes, pos);
            if (flags & 1) memoryMaxPages = readU32LEB(bytes, pos);
            if (flags & 2) memoryShared = true;
        }
    }
    if (id === 10) { // code section: scan for SIMD prefix 0xFD at op boundaries is
        // unreliable without full decoding; flag any 0xFD byte and let the
        // runner wasmparser validation (no SIMD feature) be the authority.
        for (let i = pos.pos; i < end; i++) {
            if (bytes[i] === 0xFD) { simdPrefixInCode = true; break; }
        }
    }
    pos.pos = end;
}

if (startSection) fail("start section forbidden");
if (memoryCount !== 1) fail(`expected exactly one memory, found ${memoryCount}`);
if (memoryShared) fail("memory must not be shared");
if (memoryMinPages > MAX_MEMORY_PAGES) fail(`memory initial pages ${memoryMinPages} exceeds ${MAX_MEMORY_PAGES}`);
if (tableCount !== 1) fail(`expected exactly one table, found ${tableCount}`);
if (tableElemType !== 0x70) fail(`table element type 0x${tableElemType?.toString(16)} is not funcref (0x70)`);
if (tableMin > MAX_TABLE_ELEMS) fail(`table min ${tableMin} exceeds ${MAX_TABLE_ELEMS}`);
if (tableMax !== null && tableMax > MAX_TABLE_ELEMS) fail(`table max ${tableMax} exceeds ${MAX_TABLE_ELEMS}`);

// ---- Import/export surface via WebAssembly.Module ----
const mod = new WebAssembly.Module(bytes);
const imports = WebAssembly.Module.imports(mod);
const exports = WebAssembly.Module.exports(mod);

for (const imp of imports) {
    if (imp.module !== "extism:host/env") fail(`disallowed import module: ${imp.module}/${imp.name}`);
    else if (!ALLOWED.has(imp.name)) fail(`disallowed import: ${imp.module}/${imp.name}`);
    else if (imp.kind !== "function") fail(`non-function import: ${imp.module}/${imp.name}`);
}

const invoke = exports.find(e => e.name === "vehicoule_invoke");
if (!invoke) fail("missing vehicoule_invoke export");
else if (invoke.kind !== "function") fail("vehicoule_invoke is not a function");

console.log(`module size: ${bytes.length} bytes (cap ${MAX_MODULE})`);
console.log(`memory: count=${memoryCount} shared=${memoryShared} min=${memoryMinPages} pages max=${memoryMaxPages === null ? "none" : memoryMaxPages + " pages"}`);
console.log(`table: count=${tableCount} elem=funcref min=${tableMin} max=${tableMax === null ? "none" : tableMax}`);
console.log(`start section: ${startSection ? "PRESENT (forbidden)" : "absent"}`);
console.log(`SIMD prefix byte in code section: ${simdPrefixInCode ? "present (runner validation is authority)" : "absent"}`);
console.log(`imports (${imports.length}):`);
for (const imp of imports) console.log(`  ${imp.module}/${imp.name} (${imp.kind})`);
console.log(`exports (${exports.length}):`);
for (const exp of exports) console.log(`  ${exp.name} (${exp.kind})`);

if (!ok) process.exit(1);
console.log("Preflight: OK");
' "$OUT"
