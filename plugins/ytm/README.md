# `plugins/ytm/` — YouTube Music plugin (placeholder)

Blood port of `org.vehicoule.ytm` (Contract `1.1`: `catalog`, `search`, `candidates`, `resolve`, `lyricsSearch`) from the Rust reference in `vehicoule-plugins/plugins/ytm/`.

Planned behavior (unchanged from the contract baseline unless noted):

- InnerTube endpoints via the host `http_request` only: `POST https://music.youtube.com/youtubei/v1/search|Browse?prettyPrint=false`, `POST https://www.youtube.com/youtubei/v1/player?prettyPrint=false`, `GET https://www.youtube.com/sw.js_data` (visitorData, zero-DOM extractor path `[0][2][0][0][13]`).
- **Multi-kind search (known fix):** one search request per requested `kind`, merged into a single `search` result.
- Error mapping per `contract/CONTRACT.md` §4: `429` → `rate_limited` with `retryAfterMs` from `Retry-After`; `5xx` → `transient`; malformed search body → `transient` / `SEARCH_MALFORMED` (never an empty ok); player status `UNPLAYABLE` → `unavailable`; `LOGIN_REQUIRED` with a cached visitorData → exactly one visitorData refresh, then one retry.
- Known fixes tracked in the root `README.md`: YTM R2/R4 and multi-kind search.

Error-path fixture specs for this plugin live in [`../../conformance/fixtures/errors/`](../../conformance/fixtures/errors/) (`ytm-*.json`). No `.blood` source yet — plugin code lands in a later wave on top of `sdk/`.
