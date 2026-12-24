#!/bin/bash
# Build the smoke manifest plugin to wasm32-unknown-unknown and verify
# preflight constraints against the wasmi conformance runner's rules.
#
# Usage: ./build.sh [output.wasm]
#
# Requires:
#   - blood 0.0.21 (pinned via sdk/package.blood toolchain)
#   - clang with wasm32 target (BLOOD_CC)
#   - wasm-ld (BLOOD_WASM_LD)
#
# Discovers BLOOD_CC / BLOOD_WASM_LD from the environment or common paths,
# matching vehicule-blood/probes/build-wasm.mjs.

set -euo pipefail

cd "$(dirname "$0")"

OUT="${1:-smoke_manifest.wasm}"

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
# Recipe matches vehicule-blood/probes/build-wasm.mjs:
#   blood build <entry> --target wasm32-unknown-unknown --emit cdylib -o <out>.wasm
# with BLOOD_CPU=-mno-simd128 (preflight rejects SIMD128).

BLOOD_CC="$BLOOD_CC" \
BLOOD_WASM_LD="$BLOOD_WASM_LD" \
BLOOD_CPU="-mno-simd128" \
    blood build vehicoule.sdk.smoke.invoke \
        --target wasm32-unknown-unknown \
        --emit cdylib \
        -o "$OUT"

echo "Built: $OUT ($(stat -f%z "$OUT" 2>/dev/null || stat -c%s "$OUT") bytes)"

# ---- Verify preflight constraints ---------------------------------------------
# Mirrors preflight_wasm() in vehicule-plugins/conformance/runner/src/main.rs:
#   - no start section
#   - only function imports from extism:host/env, each in the allowed set
#   - export vehicoule_invoke: () -> i32
#   - (module size, memory, table limits are enforced by the runner's catalog
#     entry; we check the import/export surface here)

node -e '
const fs = require("fs");
const bytes = fs.readFileSync(process.argv[1]);
const mod = new WebAssembly.Module(bytes);

const ALLOWED = new Set([
    "alloc", "free", "length", "length_unsafe",
    "load_u8", "load_u64", "store_u8", "store_u64",
    "input_length", "input_load_u8", "input_load_u64",
    "output_set", "error_set",
    "http_request", "http_status_code", "http_headers",
]);

const imports = WebAssembly.Module.imports(mod);
const exports = WebAssembly.Module.exports(mod);

let ok = true;
for (const imp of imports) {
    if (imp.module !== "extism:host/env") {
        console.error(`FAIL: disallowed import module: ${imp.module}/${imp.name}`);
        ok = false;
    } else if (!ALLOWED.has(imp.name)) {
        console.error(`FAIL: disallowed import: ${imp.module}/${imp.name}`);
        ok = false;
    } else if (imp.kind !== "function") {
        console.error(`FAIL: non-function import: ${imp.module}/${imp.name}`);
        ok = false;
    }
}

const invoke = exports.find(e => e.name === "vehicoule_invoke");
if (!invoke) {
    console.error("FAIL: missing vehicoule_invoke export");
    ok = false;
} else if (invoke.kind !== "function") {
    console.error("FAIL: vehicoule_invoke is not a function");
    ok = false;
}

console.log(`imports (${imports.length}):`);
for (const imp of imports) console.log(`  ${imp.module}/${imp.name} (${imp.kind})`);
console.log(`exports (${exports.length}):`);
for (const exp of exports) console.log(`  ${exp.name} (${exp.kind})`);

if (!ok) process.exit(1);
console.log("Preflight import/export surface: OK");
' "$OUT"
