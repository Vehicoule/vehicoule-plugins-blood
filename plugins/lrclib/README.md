# `plugins/lrclib/` — LRCLIB lyrics plugin (Blood)

Blood port of `org.vehicoule.lrclib` **v0.3.0** (Contract `1.0`, capability `lyrics`) from the Rust reference in `vehicoule-plugins/plugins/lrclib/`, built on top of [`../../sdk/`](../../sdk/).

## Files

| File | Role |
|---|---|
| `lrclib.blood` | The plugin (`namespace vehicoule.plugins.lrclib`): manifest + `lyrics` dispatch, URL building, bounded record decoding, `normalize`/`credits` artist matching, the `map_lrclib_error` table, and the G1/C2 album-retry flow with an injectable fetch. Exports `vehicoule_invoke`. |
| `lrclib_tests.blood` | 26 unit tests (same namespace, so `priv` helpers stay testable): credits/R1 multi-artist matching, the C2 album-retry pair, the error table, recorded.json URL exactness, bounded decoding, output shape, and dispatch. |
| `package.blood` | Package manifest: depends on `vehicoule-plugin-sdk` with `allow_ffi`, declares the `vehicoule_invoke` export symbol. |
| `build.sh` | Builds `lrclib.wasm` (wasm32-unknown-unknown, `BLOOD_CPU=-mno-simd128`) and verifies the preflight surface: size ≤ 8 MiB, no start section, one non-shared memory ≤ 256 pages, one funcref table ≤ 16 384, only allowed `extism:host/env` imports, `vehicoule_invoke` export. |

## Behavior (mirrors the Rust reference unless noted)

- `method: "lyrics"` → `GET https://lrclib.net/api/get?track_name=…&artist_name=…[&album_name=…][&duration=…]` with the Rust `percent_encode` rules (unreserved ASCII passes, space → `+`, else `%XX` uppercase), `User-Agent: Vehicoule-LRCLIB/0.3.1 (Vehicoule)`, `Accept: application/json`. The query carries `artists[0]`; `duration` is `(ms + 500) / 1000` only within 1..=3600 s.
- **G1/C2 album-retry**: a `404` when an album was supplied retries **exactly once** without `album_name` (duration and metadata guards kept); the retry's outcome is returned as-is, so the pair never exceeds two requests.
- **R1 multi-artist validation** (fix vs the reference): ALL requested artists (non-blank after trim) are validated against the response artist's `credits()` decomposition; any mismatch rejects the record as `no_match` / `ARTIST_MISMATCH`.
- Error table: `404` → `no_match` (+ vetted upstream `name` like `TrackNotFound`, else `HTTP_404`), `429` → `rate_limited` + `retryAfterMs` from `Retry-After` (delta-seconds or IMF-fixdate vs `Date`, capped at 3 600 000 ms), `400` → `unsupported_format`, `401`/`403` → `unavailable`, `5xx` → `transient` (+ `retryAfterMs` when present), transport failure / malformed body → `transient` (`LRCLIB_DECODE` / `LRCLIB_TOO_LARGE`) — never an empty `ok`.
- Match guards: title (normalized equality), artist (whole credit or one credits component), duration ±2 s when requested (`DURATION_UNKNOWN` / `DURATION_MISMATCH`), `EMPTY_LYRICS` when neither lyrics nor the instrumental marker is present.
- Output omits optional fields (`albumName`, `durationMs`, `plainLyrics`, `syncedLyrics`, `hasWordSync`) instead of emitting `null` (canonical JSON profile).
- `normalize` folds ASCII + Latin-1 + Latin Extended-A exactly like Rust's `char::to_lowercase` (verified exhaustively for U+0000..=U+017F incl. the U+0130 expansion); higher code points pass through unfolded — a safe-direction approximation. The whitespace set matches `char::is_whitespace` exactly.

## Build, test, verify

```sh
./build.sh                     # builds lrclib.wasm + preflight checks
blood test plugins/lrclib/     # plugin tests (workspace `blood test` covers sdk + all plugins)
blood check && blood lint      # finish gate
```

Conformance: stage `lrclib.wasm` as `dist/org.vehicoule.lrclib-0.3.1.wasm` with a `stage.json` entry (sha256 + size of the built module) and run the real wasmi runner — it reads `conformance/fixtures/lrclib/recorded.json` from its own repo (byte-identical to this repo's copy):

```sh
cargo run --manifest-path /Users/btw/Developer/vehicoule-plugins/conformance/runner/Cargo.toml -- --stage <stage_dir>
# => vehicule-conformance: 8 checks passed across 1 plugins
```

The 8 checks: preflight, manifest bootstrap, 3× bad-version rejection (`2.0`, `1.00`, `1`), unknown-method rejection, the recorded Bohemian Rhapsody lyrics exchange (full body replay, `syncedLyrics` present), and the synthesized-404 miss → `no_match`. The C2 album-retry pair and R1 multi-artist cases are pinned by the unit tests above (the reference runner's first-match-wins fixture lookup cannot express ordered retry sequences; the error-path specs in [`../../conformance/fixtures/errors/`](../../conformance/fixtures/errors/) normatively define the ordered consume-at-most-once matching for the future Blood runner).

Error-path fixture specs for this plugin: [`../../conformance/fixtures/errors/lrclib-album-retry-success.json`](../../conformance/fixtures/errors/lrclib-album-retry-success.json) and [`lrclib-album-retry-exhausted.json`](../../conformance/fixtures/errors/lrclib-album-retry-exhausted.json) — both replicated exactly by the unit tests (same invocation, URLs, bodies, expectations, and request counts).
