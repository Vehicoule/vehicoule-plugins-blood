# `plugins/ytm/` — YouTube Music plugin (Blood)

Blood port of `org.vehicoule.ytm` v0.5.0 (Contract `1.0`/`1.1`/`1.2`) from the Rust reference in `vehicoule-plugins/plugins/ytm/`, built on top of [`../../sdk/`](../../sdk/). The guest exposes the single `vehicoule_invoke` export with `extism:host/env` imports only (no WASI).

## Files

| File | Role |
|---|---|
| `common.blood` | Shared constants (URLs, client versions, UAs, field masks, browse IDs, bounds), wire output structs (`TrackCandidate` with `editionHints`, `SearchItem`, `CatalogItemRef`, `CatalogNavButton`, `CatalogShelf`), `VisitorState` + `should_refresh_visitor` (R2), safe JSON traversal helpers, pure helpers (`parse_duration_ms`, `ascii_lower`, `url_encode`, `json_escape`), `map_ytm_http_error`, injectable HTTP types/wrappers and Innertube payload builders. |
| `search.blood` | Multi-kind InnerTube search (songs, videos, albums, artists, playlists), merging and bounded decoding. |
| `resolve.blood` | Stream resolution (`visionOS` / `android_vr` clients) and playback URL extraction. |
| `catalog.blood` | Home shelves, Explore, Moods & Genres, category and collection-ID browsing. |
| `candidates.blood` | Playback candidate search and `lyricsSearch` support. |
| `web_recovery.blood` | Bounded web fallback recovery for filtered collections. |
| `ytm.blood` | Manifest + wire-version-gated method dispatcher (1.0/1.1/1.2) + instance-scoped visitor state via `state.c`. |
| `state.c` | C static buffer in wasm linear memory preserving `VisitorState` across calls on one instance. |
| `*_tests.blood` | Unit suites for each module (`common_tests`, `search_tests`, `resolve_tests`, `catalog_tests`, `candidates_tests`, `web_recovery_tests`, `wire_id_tests`, `ytm_tests`). |
| `package.blood` | Package manifest: depends on `vehicoule-plugin-sdk` with `allow_ffi`, declares the `vehicoule_invoke` and `ytm_state_*` exports. |
| `build.sh` | Builds `ytm.wasm` (wasm32-unknown-unknown, `BLOOD_CPU=-mno-simd128`) and verifies the preflight surface. |

## HTTP response cap (4 MiB)

The shared SDK `http_request` (`sdk/extism.blood`) returns `.None` for any response body over `MAX_HTTP_RESPONSE_BYTES` (**4 MiB**). The production fetch wrappers (`innertube_post_json`, `innertube_get`) map that case and transport failures to `HttpRes.status == 0`, which `map_ytm_http_error` turns into a typed `transient` error (`provider_code: "HTTP_TRANSPORT"`) — never a crash and never an empty `ok`.

Plugin-level response caps below the host cap provide more specific error codes:

| Cap | Constant | Provider code when exceeded |
|---|---|---|
| `/sw.js_data` | `MAX_SW_JS_DATA_BYTES` (64 KiB) | `SW_JS_DATA_TOO_LARGE` |
| Search | `MAX_SEARCH_RESPONSE_BYTES` (512 KiB) | `SEARCH_TOO_LARGE` |
| Player | `MAX_PLAYER_RESPONSE_BYTES` (512 KiB) | `PLAYER_TOO_LARGE` |
| Browse | `MAX_BROWSE_RESPONSE_BYTES` (1 MiB) | `BROWSE_TOO_LARGE` |
| Web recovery | `MAX_WEB_BYTES` (64 KiB) | `WEB_SEARCH_TOO_LARGE` |

## Error mapping (`map_ytm_http_error`)

| HTTP status | Code | providerCode | retryAfterMs |
|---|---|---|---|
| `0` (transport / over 4 MiB cap) | `transient` | `HTTP_TRANSPORT` | — |
| `400` | `unsupported_format` | `HTTP_400` | — |
| `401` | `unavailable` | `HTTP_401` | — |
| `403` | `unavailable` | `HTTP_403` | — |
| `404` | `no_match` | `HTTP_404` | — |
| `410` | `unavailable` | `HTTP_410` | — |
| `429` | `rate_limited` | `HTTP_429` | from `Retry-After` |
| `5xx` | `transient` | `HTTP_<status>` | from `Retry-After` when present |
| other | `transient` | `HTTP_<status>` | — |

## R2 visitorData refresh discipline

`should_refresh_visitor(cached, err)` returns `true` only when the visitorData was cached **and** the error's `provider_code` is `LOGIN_REQUIRED`, `HTTP_400`, or `HTTP_403`. Refresh happens at most once per resolve. A fresh (not-yet-cached) visitorData never triggers a refresh, and neither do other codes (`HTTP_404`, `HTTP_429`, `HTTP_5xx`).

## Compatibility notes

- Wire dispatch accepts `1.0`, `1.1` and the additive `1.2` draft (`MAX_MINOR = CONTRACT_MINOR_1_2`); older versions report `unsupported_format` for version-gated methods.
- `TrackCandidate` serializes `editionHints` matching the Rust reference schema.
- `MAX_BROWSE_RESPONSE_BYTES` bounds large category/collection browse responses; collection IDs are requested and recovered through renderer endpoints with provider identity preserved.

## Build, test, verify

```sh
./build.sh                      # builds ytm.wasm + preflight checks
blood test plugins/ytm/         # plugin suite (workspace `blood test`: 379 passed)
blood check && blood lint       # finish gate
```
