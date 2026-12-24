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
| `plugins/lrclib/` | LRCLIB lyrics plugin (`org.vehicoule.lrclib` v0.3.1) — Blood port |
| `plugins/ytm/` | YouTube Music plugin (`org.vehicoule.ytm` v0.5.0) — Blood port |
| `conformance/fixtures/` | Recorded scrubbed fixtures + `errors/` error-path specs (C1/C2) |
| `conformance/runner/` | Standalone wasmi error-path conformance runner (`vehicoule-error-conformance`) |
| `catalog/` | `stage.mjs` (staging + Ed25519 dev-sign/verify) + `blood_signer/` (Blood signing implementation) — **no key material in this repo** |

## Security note

Private signing keys live strictly outside any repository. Nothing under `vehicoule-plugins/catalog/root/` (or any private key material) may be copied into this repo; see [`catalog/README.md`](catalog/README.md). `catalog/stage.mjs dev-sign` generates ephemeral Ed25519 keypairs in `/tmp` (mode 0700) purely for local dev verification.

## Status

Current workspace: Blood 0.0.22, shared plugin SDK (`sdk/`), LRCLIB (`org.vehicoule.lrclib` v0.3.1) and YouTube Music (`org.vehicoule.ytm` v0.5.0). The YTM plugin implements contract wire 1.0/1.1 plus the additive wire 1.2 catalog/explore methods, edition hints, collection ID browsing and recovery, playlist prefix parity, the shared 4 MiB HTTP cap and instance-scoped visitor state. Every guest builds to a drop-in Wasm replacement for the Rust reference plugin against the single `vehicoule_invoke` export and `extism:host/env` imports (no WASI).

### Verified checks (2026-12-24)

| Suite | Result |
|---|---|
| `blood check` (workspace) | ok |
| `blood test` (workspace) | 379 passed, 0 failed |
| `blood lint` (workspace and packages) | 0 findings |
| `blood test catalog/blood_signer` | 26 passed, 0 failed |
| `catalog/stage.mjs verify` (stage + catalog) | PASSED (both plugins) |
| Error runner — lrclib (C2) | 2/2 PASS |
| Error runner — ytm (C1) | 5/5 PASS (including warmup refresh) |

Build each guest with `plugins/lrclib/build.sh` and `plugins/ytm/build.sh`; both assert the preflight import/export surface (no WASI, no start section, only allowed `extism:host/env` imports).

### Known deviations and follow-ups

- **Reference runner wire-1.2 negotiation check** — the Rust reference conformance runner was written for max wire 1.1 and rejects YTM wire 1.2 (`MAX_MINOR = CONTRACT_MINOR_1_2`); the offline error-path runner and Blood tests cover the C1/C2 and catalog paths. Re-running the reference runner against the current Blood guests is a CI follow-up.
- **Instance-scoped `VisitorState`** — Blood rejects top-level mutable `let` ("a top-level value is a `const`"), so the production dispatcher cannot hold module-level state in Blood code. `plugins/ytm/state.c` provides a C static buffer in wasm linear memory (`.bss`) that persists across `vehicoule_invoke` calls on the same instance — the exact equivalent of the Rust reference's `static VISITOR_DATA: Mutex<Option<String>>`. Verified by the `ytm-resolve-login-required-refresh.json` warmup spec on the real wasmi runner.

The root `workspace.blood` (toolchain 0.0.22) groups `sdk` + `plugins/lrclib` + `plugins/ytm`.
