# `sdk/` — Blood plugin SDK

Shared Blood modules that every Vehicoule plugin links against. Pinned to Blood **0.0.21** via `package.blood` (`toolchain: "0.0.21"`); bumping to 0.0.22 is a one-line change.

## Files

| File | Role |
|---|---|
| `host.c` | Extism C shim: exactly the 16 `extism:host/env` imports allowed by the signed catalog `requiredHostImports` and the wasmi conformance runner preflight. No `var_get`/`var_set`, no `log_*`. Wrapper symbols use the `vpl_` prefix to avoid collisions with compiler-rt builtins (`free`, `alloc`). Guarded by `#ifdef __wasm__` with native no-op stubs so `blood test` links. |
| `extism.blood` | Low-level Blood bindings to `host.c` (`extern service Host`), chunked `load_u64`/`store_u64` + trailing `load_u8`/`store_u8` helpers (host blocks are external to linear memory), and high-level helpers: `read_input()`, `set_output()`, `set_error()`, `http_request()`. Limits: `MAX_HTTP_CALLS = 12`, `MAX_HOST_ALLOC = 8 MiB`, `MAX_HTTP_RESPONSE = 2 MiB`. No WASI. |
| `contract.blood` | Contract v1 wire types and helpers: `ErrorCode` (7 snake_case wire strings), `PluginError` (optional fields omitted, never `null`), `ok_envelope`/`err_envelope`, `negotiate_version`, `parse_invoke_request`, `non_null_*` field helpers, `check_len`/`check_limit`, `parse_retry_after_ms` + `parse_imf_fixdate` (capped at 3 600 000 ms). |
| `contract_tests.blood` | 27 unit tests covering retry-after parsing, version negotiation, envelope formatting, `non_null` vs absent, error code wire strings, and boundary checks. Run: `blood test sdk/`. |
| `smoke_manifest.blood` | Minimal manifest-only plugin exporting `vehicoule_invoke`. Responds to `method: "manifest"`, rejects everything else with `unsupported_format`. Used to prove the SDK passes the real wasmi conformance runner. |
| `build.sh` | Builds the smoke plugin to `wasm32-unknown-unknown` with `BLOOD_CPU=-mno-simd128` and verifies the preflight import/export surface. Discovers `BLOOD_CC`/`BLOOD_WASM_LD` from the environment or common paths. |
| `package.blood` | Package manifest: `toolchain: "0.0.21"`, FFI symbols + `c_sources: ["host.c"]`. |

## Build recipe

```sh
BLOOD_CC=/usr/bin/clang \
BLOOD_WASM_LD=/Users/btw/.swiftly/bin/wasm-ld \
BLOOD_CPU=-mno-simd128 \
    blood build vehicoule.sdk.smoke.invoke \
        --target wasm32-unknown-unknown \
        --emit cdylib \
        -o smoke_manifest.wasm
```

Or simply: `./build.sh` (discovers the toolchain automatically).

## Conformance verification

The smoke `.wasm` passes the real wasmi runner from `vehicoule-plugins/conformance/runner`:

```sh
# Stage directory with stage.json + dist/org.vehicoule.smoke-0.1.0.wasm
cargo run -p vehicoule-conformance --manifest-path /Users/btw/Developer/vehicoule-plugins/Cargo.toml -- --stage /path/to/stage
# => vehicoule-conformance: 6 checks passed across 1 plugins
```

The 6 checks: preflight, manifest bootstrap, 3x bad-version rejection (`2.0`, `1.00`, `1`), unknown-method rejection.

## Blood 0.0.21 wasm32 quirks (for Wave 1E/2)

- **C symbol collisions**: wrapper names like `free`/`alloc` collide with compiler-rt builtins at wasm link time. Use a prefix (`vpl_*`).
- **`#ifdef __wasm__` guard**: `__attribute__((import_module))` only applies to wasm targets; native `blood test` builds need no-op stubs behind `#ifdef __wasm__`.
- **`let mut` removed**: locals are mutable by default; write `let`, not `let mut`.
- **No `move self`**: method receivers are named parameters (`fn T.f(move this: T, ...)`).
- **No adjacent string literal concatenation**: build long strings on one line or with `std.text.join`.
- **`@std.Json` attributes use `:` not `=`**: `@std.Json(rename_all: "snake_case")`, `@std.Json(omit_empty: true)`.
- **`std.json.Cursor.opt_field` treats JSON `null` same as absent**; use `get_field` to distinguish explicit `null` from a missing key.
- **`std.text.from_utf8` takes `Vec<u8>`**; use `std.text.from_utf8_slice` for `[u8]`.
- **Closures can't live in locals**: extract helpers as `priv fn` instead.
- **`u64` has no `.min()` method**: use `std.num.min(a, b)`.
- **Blood runtime exports** (`memory`, `__wasm_call_ctors`, `blood_alloc`, `blood_free`, `__blood_last_trap_ptr`) appear alongside `vehicoule_invoke`; the runner's preflight only checks imports and the `vehicoule_invoke` export, so these are harmless.
