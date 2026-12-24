# `conformance/fixtures/errors/` — error-path fixture specs (C1/C2)

Deterministic recorded/synthetic **error-path** fixture specs for the Blood plugins, closing the
audit findings in `vehicoule-blood/docs/migration/audit/providers.md`:

- **C1** — Wasm-level error-path fixtures for YTM (429 + `Retry-After`, 5xx, malformed search
  body, resolve `UNPLAYABLE`, resolve `LOGIN_REQUIRED` visitorData refresh). Addresses **G2**
  (reference runner exercised success paths only).
- **C2** — the LRCLIB album-retry pair (404 with album → 200 without album; both 404 →
  `no_match` / `TrackNotFound`). Addresses **G1** (pair never driven).

These specs are the norm for the future Blood conformance runner (gate **G2** of the rewrite
plan). They extend the reference `recorded.json` exchange format; the recorded fixtures under
`../lrclib/` and `../ytm/` are copied intact and unchanged.

## File format

```json
{
  "specVersion": 1,
  "id": "kebab-case-unique-id",
  "pluginId": "org.vehicoule.ytm",
  "title": "short human-readable title",
  "description": "behavior this spec pins, with audit refs",
  "auditRefs": ["C1", "G2"],
  "warmup": [ { "invocation": { ... }, "exchanges": [ ... ], "expect": { ... } } ],
  "invocation": { "contractVersion": "1.1", "method": "resolve", "params": { ... } },
  "exchanges": [
    {
      "method": "POST",
      "url": "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
      "bodyContains": ["\"videoId\":\"BSTsnWoslP4\""],
      "statusCode": 200,
      "headers": { "content-type": "application/json" },
      "body": "{ ... response body as a JSON string ... }"
    }
  ],
  "expect": {
    "ok": false,
    "error": { "code": "unavailable", "providerCode": "UNPLAYABLE", "absent": ["retryAfterMs"] },
    "resultSubset": { "providerId": "BSTsnWoslP4" },
    "httpRequestCount": 2
  }
}
```

- `warmup` (optional): prior invocations executed **on the same plugin instance** before the
  invocation under test, each with their own `exchanges`/`expect`. Used to establish in-instance
  state (e.g. a cached YTM `visitorData`) that the error path depends on. Addresses audit **R2**
  (instance-state-dependent behavior untestable without this).
- `invocation`: the exact `InvokeRequest` envelope sent to `vehicoule_invoke`.
- `exchanges`: the HTTP exchanges the host must serve, in the reference `recorded.json` shape
  (`method`, `url`, optional `bodyContains` needles, `statusCode`, `headers`, `body`).

## Matching semantics (normative for the Blood runner)

Unlike the reference runner's first-match-wins lookup — which cannot express retry sequences —
these specs use **ordered, consume-at-most-once** matching:

1. Exchanges are tried in file order; each exchange is consumed at most once per invocation
   (warmup phases have their own exchange lists).
2. An incoming host `http_request` matches an exchange when the method (case-insensitive) and the
   exact URL match and **all** `bodyContains` needles appear in the request body.
3. The first unconsumed matching exchange is consumed and its response returned. A request
   matching no unconsumed exchange is a **fixture violation** (fail, do not synthesize 404).
4. At the end of the invocation, every exchange must be consumed and the total host
   `http_request` count must equal `expect.httpRequestCount`. Any extra request (e.g. a second
   visitorData refresh, an unbounded retry loop) is a fixture violation.

## `expect` semantics

- `ok` (required): expected envelope `ok` value.
- `error` (when `ok: false`): subset match on the error object — listed fields (`code`,
  `providerCode`, `retryAfterMs`, `retryable`, `message`) must equal the actual values;
  `absent` lists fields that must not be present. Plugins never emit `plugin_failure` or a
  `subcode` (CONTRACT.md §2); error `message` is fixed plugin text.
- `resultSubset` (when `ok: true`): subset match on the result object.
- `httpRequestCount` (required): exact number of host `http_request` calls for the invocation.

## Pinned invariants

- A malformed upstream payload is `transient` with a vetted `providerCode`
  (e.g. `SEARCH_MALFORMED`) — **never** an empty `ok` result (CONTRACT.md §4).
- `429` maps to `rate_limited` with `retryAfterMs` parsed from `Retry-After` (delta-seconds ×
  1000, capped at 3 600 000 ms).
- `5xx` maps to `transient`; `Retry-After` on a 5xx is honored when present.
- LRCLIB `404` maps to `no_match` with the vetted upstream `name` (`TrackNotFound`) as
  `providerCode`; the album retry happens **at most once**.
- YTM `LOGIN_REQUIRED` with a **cached** `visitorData` triggers **exactly one** `sw.js_data`
  refresh and **exactly one** player retry with the fresh `visitorData`.

## Scope note

The reference YTM resolve falls back to a second client (ANDROID_VR) on any non-`rate_limited`
error (audit **R4**, a known fix in this rewrite). These specs pin single-client attempts via the
diagnostic `preferredClient` input so each fixture isolates exactly one error path; client
fallback policy is specified separately with the R4 fix.

## Files

| File | Pins |
|---|---|
| `lrclib-album-retry-success.json` | C2/G1 — 404 with album → retry without album → 200 returns lyrics |
| `lrclib-album-retry-exhausted.json` | C2/G1 — both 404 → `no_match` / `TrackNotFound`, exactly 2 requests |
| `ytm-search-rate-limited.json` | C1/G2 — 429 + `Retry-After: 12` → `rate_limited`, `retryAfterMs: 12000` |
| `ytm-search-transient-503.json` | C1/G2 — 503 → `transient` / `HTTP_503`, no `retryAfterMs` |
| `ytm-search-malformed.json` | C1/G2 — 200 malformed search body → `transient` / `SEARCH_MALFORMED`, never empty ok |
| `ytm-resolve-unplayable.json` | C1/G2 — player `UNPLAYABLE` → `unavailable` / `UNPLAYABLE` |
| `ytm-resolve-login-required-refresh.json` | C1/G2/R2 — cached visitorData + `LOGIN_REQUIRED` → exactly one refresh then one retry |
