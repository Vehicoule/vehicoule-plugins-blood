# `sdk/` — Blood plugin SDK (placeholder)

Wave 1 of this repository will add the shared Blood modules that every plugin links against:

- **`extism.blood`** — minimal Extism host-ABI bindings for the `extism:host/env` import module (`alloc`, `free`, `length`, `load_u8`, `store_u8`, `input_load_u8`, `output_set`, `http_request`, `var/get`, `var/set`, …) and the single `vehicoule_invoke: () -> i32` export discipline (UTF-8 JSON in/out via Extism buffers, no WASI).
- **`contract.blood`** — Contract v1 wire types and helpers: `InvokeRequest` / `InvokeResponse` envelopes, version negotiation (`1.<min>` rule), the shared error codes (`no_match`, `unavailable`, `offline`, `rate_limited`, `transient`, `unsupported_format`), `Retry-After` parsing, and bounded decoders. Optional fields are omitted rather than emitted as `null` (canonical JSON profile).

This wave intentionally contains **no `.blood` source code** yet — only this `package.blood` manifest (a valid library-style package with no entry point) so the directory layout and package naming are settled before real code lands. Do not build against this package until Wave 1.
