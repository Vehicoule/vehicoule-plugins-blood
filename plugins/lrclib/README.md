# `plugins/lrclib/` — LRCLIB lyrics plugin (placeholder)

Blood port of `org.vehicoule.lrclib` (Contract `1.0`, capability `lyrics`) from the Rust reference in `vehicoule-plugins/plugins/lrclib/`.

Planned behavior (unchanged from the contract baseline unless noted):

- `method: "lyrics"` against `https://lrclib.net/api/get`, with the album-retry discipline: a `404` when an `album` was supplied retries **once** without `album_name`; a second `404` maps to `no_match` with `providerCode` `TrackNotFound`.
- Error mapping per `contract/CONTRACT.md` §4 (`404` → `no_match`, `429` → `rate_limited` with `Retry-After`, `5xx` → `transient`, malformed payload → `transient` / `LRCLIB_DECODE`, never an empty ok).
- Known fixes tracked in the root `README.md`: LRCLIB G1/R1.

Error-path fixture specs for this plugin live in [`../../conformance/fixtures/errors/`](../../conformance/fixtures/errors/) (`lrclib-album-retry-*.json`). No `.blood` source yet — plugin code lands in a later wave on top of `sdk/`.
