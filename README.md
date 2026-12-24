# `vehicoule-plugins-blood`

Blood-written Wasm guest plugins for [Vehicoule](https://github.com/Vehicoule/vehicoule-app), targeting the Extism host ABI (`extism:host/env`) with a single `vehicoule_invoke: () -> i32` export and **no WASI**. This repository re-implements the plugins of the sibling `vehicoule-plugins` repository (the Rust reference) in [Blood](https://github.com/Vehicoule/vehicoule-blood), against the same wire contract and the same signed catalog format.

## Goals

- **Same contract, new implementation language.** Plugins speak Contract v1 (`1.0` / `1.1` / `1.2`) exactly as specified in [`contract/CONTRACT.md`](contract/CONTRACT.md) and the additive wire `1.2` draft in [`contract/EXPLORE-1.2.md`](contract/EXPLORE-1.2.md): UTF-8 JSON `InvokeRequest` / `InvokeResponse` envelopes over the single `vehicoule_invoke` export, targeting `wasm32-unknown-unknown` with no WASI and only `extism:host/env` imports.
- **Same signed catalog format.** Catalog documents (`keys.json`, `index.json`), Ed25519 `verify_strict` signatures, canonical JSON profile v1, and the TUF-lite root/catalog role split are identical to `vehicoule-plugins/catalog/` (see [`catalog/README.md`](catalog/README.md)). Blood-built `.wasm` artifacts are drop-in replacements for the Rust-built ones.
- **Offline conformance.** Recorded, scrubbed HTTP fixtures under [`conformance/fixtures/`](conformance/fixtures/) drive a deterministic offline runner, including the error-path specs in [`conformance/fixtures/errors/`](conformance/fixtures/errors/).

## Known fixes vs. the Rust reference

This rewrite intentionally fixes behaviors tracked from the reference implementation:

| Fix | Description |
|---|---|
| YTM multi-kind search | One InnerTube search per requested `kind` (songs, videos, albums, artists, playlists), merged into a single result, instead of the reference plugin's single-kind search. |
| Typed errors | Plugin-internal errors are typed Blood values mapped to the shared error codes at the envelope boundary (typed error propagation), not stringly-typed construction. |
| LRCLIB G1/R1 | LRCLIB lyrics gap/retry fixes (G1) and robustness fixes (R1), including the album-retry pair covered by `conformance/fixtures/errors/`. |
| YTM R2/R4 | YTM robustness rounds 2 and 4 (visitorData refresh discipline, player/status mapping hardening). |
| Error-path conformance G2/C1/C2 | Deterministic error-path fixture specs (C1/C2) under `conformance/fixtures/errors/` and the gate (G2) that runs them. |

Plus additive wire-level improvements noted at the top of [`contract/CONTRACT.md`](contract/CONTRACT.md): optional null-omitted fields and multi-kind YTM search.

## Repository layout

| Path | Role |
|---|---|
| `contract/CONTRACT.md` | Contract v1 baseline (copied from `vehicoule-plugins`) + Blood-rewrite additive notice |
| `contract/EXPLORE-1.2.md` | Additive wire `1.2` draft (Explore / Moods & Genres / Category, multi-kind search) |
| `sdk/` | Blood SDK for plugins (Wave 1: `extism.blood`, `contract.blood`) |
| `plugins/lrclib/` | LRCLIB lyrics plugin (`org.vehicoule.lrclib` v0.3.0) — Blood port |
| `plugins/ytm/` | YouTube Music plugin (`org.vehicoule.ytm` v0.4.1) — Blood port (Waves 2+3) |
| `conformance/fixtures/` | Recorded scrubbed fixtures + `errors/` error-path specs (C1/C2) |
| `conformance/runner/` | Standalone wasmi error-path conformance runner (`vehicoule-error-conformance`) |
| `catalog/` | `stage.mjs` (staging + Ed25519 dev-sign/verify) + `blood_signer/` (Blood signing implementation) — **no key material in this repo** |

## Security note

Private signing keys live strictly outside any repository. Nothing under `vehicoule-plugins/catalog/root/` (or any private key material) may be copied into this repo; see [`catalog/README.md`](catalog/README.md). `catalog/stage.mjs dev-sign` generates ephemeral Ed25519 keypairs in `/tmp` (mode 0700) purely for local dev verification.

## Status

Wave 0A (scaffold): contract baseline, fixture copy, error-path specs, placeholders. Wave 1B: SDK (`sdk/extism.blood`, `sdk/contract.blood`) + smoke plugin proven against the real wasmi runner. **Wave 1E: `plugins/lrclib/` — `org.vehicoule.lrclib` v0.3.0 rewritten in Blood on top of `sdk/`, with the G1/C2 album-retry pair and R1 multi-artist validation pinned by unit tests and the module proven against the real wasmi conformance runner (8 checks).** **Wave 2: workspace bumped to Blood 0.0.22; `plugins/ytm/` completed with all five modules — `common.blood` (foundation), `search.blood`, `resolve.blood`, `catalog.blood`, `candidates.blood` + `web_recovery.blood` — following the Wave 1E injectable-fetch pattern.** **Wave 3B: `plugins/ytm/ytm.blood` dispatcher wired (manifest + version-gated method dispatch at wire 1.0/1.1/1.2 + instance-scoped `VisitorState` via a C static in `state.c` + `@export("vehicoule_invoke")`), `ytm.wasm` built, and all conformance suites run.**

### Verified metrics (Wave 3B)

| Metric | `lrclib.wasm` | `ytm.wasm` |
|---|---|---|
| Module size | 414,338 bytes | 1,119,532 bytes |
| Memory | 1 × 17 pages (not shared) | 1 × 17 pages (not shared) |
| Table | 1 × funcref (min 1, max 1) | 1 × funcref (min 4, max 4) |
| Imports | 14 × `extism:host/env` functions | 14 × `extism:host/env` functions |
| Exports | 6 (incl. `vehicoule_invoke`) | 6 (incl. `vehicoule_invoke`) |
| Start section | absent | absent |

| Suite | Result |
|---|---|
| `blood check` (workspace) | ok |
| `blood test` (workspace) | 319 passed, 0 failed |
| `blood lint` (workspace) | 43 pre-existing warnings in Wave 2 files (0 in Wave 3B files) |
| Error runner — lrclib (C2) | 2/2 PASS |
| Error runner — ytm (C1) | 5/5 PASS (incl. `ytm-resolve-login-required-refresh` warmup) |
| Reference runner — lrclib | 8/8 checks PASS |
| Reference runner — ytm | Fails on `editionHints` deserialization (known Wave 2 deviation: Blood `TrackCandidate` omits the CONTRACT.md §5 `editionHints` field) |
| `catalog/stage.mjs verify` (stage + catalog) | PASSED (both plugins) |
| `catalog/blood_signer` tests | 26/26 PASS |

### Known deviations and follow-ups

- **`TrackCandidate.editionHints`** — CONTRACT.md §5 requires `editionHints` on `TrackCandidate`; the Blood port (Wave 2 design decision, documented in `candidates.blood`) omits it and detects live/karaoke cues from title/album text instead. This causes the Rust reference conformance runner to fail deserialization of `candidates`/`lyricsSearch` responses. Follow-up: add `EditionHints` to `common.blood` `TrackCandidate` and update all constructors.
- **Reference runner wire-1.2 negotiation check** — the Rust reference runner asserts that wire `1.2` is rejected for catalog-capable plugins (written for the Rust reference, max wire 1.1). The Blood ytm plugin intentionally supports wire 1.2 (`MAX_MINOR = CONTRACT_MINOR_1_2`). This check would fail even if the `editionHints` issue were resolved.
- **Instance-scoped `VisitorState`** — Blood rejects top-level mutable `let` ("a top-level value is a `const`"), so the production dispatcher cannot hold module-level state in Blood code. `plugins/ytm/state.c` provides a C static buffer in wasm linear memory (`.bss`) that persists across `vehicoule_invoke` calls on the same instance — the exact equivalent of the Rust reference's `static VISITOR_DATA: Mutex<Option<String>>`. Verified by the `ytm-resolve-login-required-refresh.json` warmup spec on the real wasmi runner.
- **`blood lint` warnings** — 43 pre-existing warnings in the Wave 2 module/test files (`unused_closure_param`, `empty_catch_swallow`, `conditional_assert`, `shadowed_param`, `manual_for_else`). The Wave 3B files (`ytm.blood`, `ytm_tests.blood`, `state.c`, `build.sh`) are lint-clean. These were present before Wave 3B and are tracked for a future cleanup pass.

The root `workspace.blood` (toolchain 0.0.22) groups `sdk` + `plugins/lrclib` + `plugins/ytm`.
