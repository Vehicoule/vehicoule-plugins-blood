# `plugins/ytm/` — YouTube Music plugin (Blood)

Blood port of `org.vehicoule.ytm` from the Rust reference in `vehicoule-plugins/plugins/ytm/`, built on top of [`../../sdk/`](../../sdk/). Wave 2 adds the shared foundation (`common.blood`) that the four parallel Wave 2 modules (`search.blood`, `resolve.blood`, `catalog.blood`, `candidates.blood` + `web_recovery.blood`) import.

## Files

| File | Role |
|---|---|
| `common.blood` | Shared constants (URLs, client versions, UAs, field masks, browse IDs, bounds — all verbatim from the Rust reference), wire output structs (`TrackCandidate`, `SearchItem`, `CatalogItemRef`, `CatalogNavButton`, `CatalogShelf`), `VisitorState` + `should_refresh_visitor` (R2), safe JSON traversal helpers (`obj_field`, `arr_at`, `str_field`, `u64_field`, `runs_text`, `best_thumbnail`), pure helpers (`parse_duration_ms`, `ascii_lower`, `url_encode`, `json_escape`), `map_ytm_http_error`, injectable HTTP types (`HttpReq`/`HttpRes`), production HTTP wrappers (`innertube_post_json`, `innertube_get`), Innertube payload builders (`web_remix_context`, `visionos_context`, `android_vr_context`, `web_context`), and `extract_visitor_data_from_sw_js`. |
| `common_tests.blood` | 47 unit tests covering all of the above. |
| `package.blood` | Package manifest: depends on `vehicoule-plugin-sdk` with `allow_ffi`, declares the `vehicoule_invoke` export symbol. |

## HTTP response size cap (2 MiB)

The SDK's `http_request` (`sdk/extism.blood`) refuses any response body over `MAX_HTTP_RESPONSE` (**2 MiB**) by returning `.None`. Live `FEmusic_moods_and_genres_category` browse responses can exceed 2 MiB. The production fetch wrappers (`innertube_post_json`, `innertube_get`) map that case — and transport failures — to `HttpRes.status == 0`, which `map_ytm_http_error` turns into a clean typed `transient` error with `provider_code: "HTTP_TRANSPORT"`. **Never a crash, never an empty `ok`.**

Plugin-level response caps below the 2 MiB host cap provide more specific error codes:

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
| `0` (transport / over 2 MiB cap) | `transient` | `HTTP_TRANSPORT` | — |
| `400` | `unsupported_format` | `HTTP_400` | — |
| `401` | `unavailable` | `HTTP_401` | — |
| `403` | `unavailable` | `HTTP_403` | — |
| `404` | `no_match` | `HTTP_404` | — |
| `410` | `unavailable` | `HTTP_410` | — |
| `429` | `rate_limited` | `HTTP_429` | from `Retry-After` |
| `5xx` | `transient` | `HTTP_<status>` | from `Retry-After` when present |
| other | `transient` | `HTTP_<status>` | — |

Note: the Rust reference maps `404` to `unavailable`; the Blood port maps it to `no_match` per the Wave 2 spec.

## R2 visitorData refresh discipline

`should_refresh_visitor(cached, err)` returns `true` only when the visitorData was cached **and** the error's `provider_code` is `LOGIN_REQUIRED`, `HTTP_400`, or `HTTP_403`. Refresh happens at most once per resolve. A fresh (not-yet-cached) visitorData never triggers a refresh, and neither do other codes (`HTTP_404`, `HTTP_429`, `HTTP_5xx`).

## Build, test, verify

```sh
blood test plugins/ytm/     # 47 common tests (+ 53 existing at workspace scope)
blood check && blood lint   # finish gate
```

Wave 2 modules (`search.blood`, `resolve.blood`, `catalog.blood`, `candidates.blood`, `web_recovery.blood`) will be added in the 4-way parallel fan-out on top of this foundation. Each module follows the Wave 1E injectable-fetch pattern: pure operations take a `fetch: HttpReq -> HttpRes` closure; the production wrapper (`needs { Host }`) passes `innertube_post_json` / `innertube_get`.
