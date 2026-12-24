# `sdk/` — Blood plugin SDK

Shared Blood modules that every Vehicoule plugin links against. Pinned to Blood **0.0.22** via the root `workspace.blood` (`toolchain: "0.0.22"`; the pin is root-only once a workspace exists, so it moved out of `package.blood` in Wave 1E).

## Files

| File | Role |
|---|---|
| `host.c` | Extism C shim: exactly the 16 `extism:host/env` imports allowed by the signed catalog `requiredHostImports` and the wasmi conformance runner preflight. No `var_get`/`var_set`, no `log_*`. Wrapper symbols use the `vpl_` prefix to avoid collisions with compiler-rt builtins (`free`, `alloc`). Guarded by `#ifdef __wasm__` with native no-op stubs so `blood test` links. |
| `extism.blood` | Low-level Blood bindings to `host.c` (`extern service Host`), chunked `load_u64`/`store_u64` + trailing `load_u8`/`store_u8` helpers (host blocks are external to linear memory), and high-level helpers: `read_input()`, `set_output()`, `set_error()`, `http_request()`, `http_request_checked()`. Limits: `MAX_HTTP_CALLS = 12`, `MAX_HOST_ALLOC = 8 MiB`, `MAX_HTTP_RESPONSE_BYTES = 4 MiB`. No WASI. |
| `contract.blood` | Contract v1 wire types and helpers: `ErrorCode` (7 snake_case wire strings), `PluginError` (optional fields omitted, never `null`), `ok_envelope`/`err_envelope`, `negotiate_version` (accepts wire `1.0`/`1.1`/`1.2` via `CONTRACT_MINOR_1_0`/`_1_1`/`_1_2`), `dispatch_minor`, `parse_invoke_request`, `non_null_*` field helpers, `check_len`/`check_limit`, `parse_retry_after_ms` + `parse_imf_fixdate` (capped at 3 600 000 ms). |
| `contract_tests.blood` | Unit tests covering retry-after parsing, version negotiation (minors 0/1/2), envelope formatting, `non_null` vs absent, error code wire strings, and boundary checks. Run: `blood test sdk/`. |
| `smoke_manifest.blood` | Minimal manifest-only plugin exporting `vehicoule_invoke`. Responds to `method: "manifest"`, rejects everything else with `unsupported_format`. Used to prove the SDK passes the real wasmi conformance runner. |
| `build.sh` | Builds the smoke plugin to `wasm32-unknown-unknown` with `BLOOD_CPU=-mno-simd128` and verifies the preflight import/export surface. Discovers `BLOOD_CC`/`BLOOD_WASM_LD` from the environment or common paths. |
| `package.blood` | Package manifest: FFI symbols + `c_sources: ["host.c"]` (no `toolchain` — root-only in a workspace). |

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

## Blood 0.0.22 wasm32 quirks (for Wave 1E/2)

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

### Wave 1E additions (learned building plugins/lrclib — read before Wave 2)

- **Workspaces**: cross-package `.Path` deps are refused outside a workspace ("declare both packages in a workspace at their common ancestor"). The root `workspace.blood` lists `members: ["sdk", "plugins/lrclib"]`; member `package.blood` files must NOT repeat `toolchain` (root-only field). A plugin depending on the SDK writes `Dep { name: "vehicoule-plugin-sdk", allow_ffi: true }` plus its own `ffi: Ffi { symbols: ["vehicoule_invoke"] }`; the SDK's `host.c` is then compiled and linked into the plugin's wasm automatically (verified: imports appear, dead-stripped when unused).
- **Injectable fetch pattern**: a `priv fn handle(input, fetch: str -> FetchOutcome)` with no `needs` takes a plain closure; the production wrapper (`needs { Host }`) passes `{ url => fetch_get(url) }` and the effect check fires at the closure literal's enclosing definition (`service_wiring` if `needs` is missing). Tests pass pure mock closures. Closures CAN mutate captured locals (e.g. record request URLs into a `Vec`) — clone view params (`.clone()`) when pushing them.
- **Match payloads borrow by default**: `match` on an owned local/temporary moves payloads out; `match` on a borrowed parameter yields views (`view_escapes` if returned). Take `move` params to own payloads; `move` is not allowed inside match patterns (`.Err(move e)` is a syntax error) — put it on the parameter.
- **`assert x is .Ok(b)` bindings live only inside that expression** — use `let .Ok(b) = x else { return assert(false) }` to bind across statements.
- **Array literals are fixed-size arrays** (`[str; 3]`), not `Vec`: no `.contains`/`.view_of`. Build `Vec.new<T>()` + `.push(...)`; tuple arrays need an explicit annotation (`let cases: [(u64, str); 6] = [...]`).
- **`std.text.from_utf8` takes its argument by view** — call `std.text.from_utf8(b)`, not `from_utf8(move b)`.
- **`catch` binds looser than `==`**: parenthesize `(f() catch { ... }) == v` or bind to a `let` first.
- **`priv` items are visible to sibling files that share the same `namespace`** in the same package — test files use the implementation's namespace to test `priv` helpers without widening the API; `*_tests.blood` files are skipped by `blood build`.
- **No Unicode lowercase in std**: `normalize` had to implement `char::to_lowercase` manually (ASCII + Latin-1 + Latin Extended-A ranges, exact vs Rust for U+0000..=U+017F; higher planes unfolded). `std.text.decode_char`/`push_scalar`/`matches_at` cover the byte-level work; `std.text.eq_ignore_ascii_case` exists for header names.
- **`std.f64.to_u64()` is a wasm cast intrinsic**: it traps on NaN/out-of-range instead of saturating like Rust's `as`. Guard (`is_finite && 0.0 <= d <= max`) BEFORE casting, in the same order as the Rust filter.
- **SDK `http_request` caps responses at 4 MiB** (`MAX_HTTP_RESPONSE_BYTES`) returning `.None`; `http_request_checked` returns `.TooLarge(size)` to distinguish oversized from transport failure. A plugin-level smaller cap (LRCLIB's 1 MiB → `LRCLIB_TOO_LARGE`, YTM's 1 MiB browse / 512 KiB search) still applies below that. The pinned production host enforces its own 2 MiB cap (`Limits::default().max_http_response_bytes` in `vehicoule-plugins-host`), so the effective cap against that host is 2 MiB; a host can opt in to the full 4 MiB SDK ceiling via `Limits` override.
- **`blood test` at workspace scope runs every member's tests** (running from `plugins/lrclib/` also ran the SDK's 27 tests).

### Wave 2.0 additions (0.0.21 → 0.0.22 bump)

- **`sealed_field_read`** (new in 0.0.22): reading a `priv`-sealed field from outside the type's realm is now a check error. Fix: read through a `pub` accessor in the type's own namespace. No impact on this repo's existing code (all cross-file access goes through `pub` items or same-namespace `priv`).
- **No `+` on `str`**: string concatenation with `+` is refused; use interpolation `"${a}${b}"`, `std.text.join`, or `push` on an owned copy. (Already a 0.0.21 quirk; enforced more strictly in 0.0.22.)
- **Integer overflow traps**: arithmetic overflow is a trap, not a wrap. Score-packing tricks like `flag * u64::MAX + area` overflow; use explicit multi-field comparison instead.
