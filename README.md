# `vehicoule-plugins-blood`

Blood-written Wasm guest plugins for [Vehicoule](https://github.com/Vehicoule/vehicoule-app), targeting the Extism host ABI (`extism:host/env`) with a single `vehicoule_invoke: () -> i32` export and **no WASI**. This repository re-implements the plugins of the sibling `vehicoule-plugins` repository (the Rust reference) in [Blood](https://github.com/Vehicoule/vehicoule-blood), against the same wire contract and the same signed catalog format.

## Goals

- **Same contract, new implementation language.** Plugins speak Contract v1 (`1.0` / `1.1`) exactly as specified in [`contract/CONTRACT.md`](contract/CONTRACT.md): UTF-8 JSON `InvokeRequest` / `InvokeResponse` envelopes over the single `vehicoule_invoke` export, targeting `wasm32-unknown-unknown` with no WASI and only `extism:host/env` imports.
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
| `sdk/` | Blood SDK for plugins (Wave 1: `extism.blood`, `contract.blood`) |
| `plugins/lrclib/` | LRCLIB lyrics plugin (`org.vehicoule.lrclib`) — Blood port |
| `plugins/ytm/` | YouTube Music plugin (`org.vehicoule.ytm`) — Blood port (Wave 2.0: `common.blood` foundation) |
| `conformance/fixtures/` | Recorded scrubbed fixtures (copied intact) + `errors/` error-path specs |
| `catalog/` | Signing-format notes only — **no key material in this repo** |

## Security note

Private signing keys live strictly outside any repository. Nothing under `vehicoule-plugins/catalog/root/` (or any private key material) may be copied into this repo; see [`catalog/README.md`](catalog/README.md).

## Status

Wave 0A (scaffold): contract baseline, fixture copy, error-path specs, placeholders. Wave 1B: SDK (`sdk/extism.blood`, `sdk/contract.blood`) + smoke plugin proven against the real wasmi runner. **Wave 1E: `plugins/lrclib/` — `org.vehicoule.lrclib` v0.3.0 rewritten in Blood on top of `sdk/`, with the G1/C2 album-retry pair and R1 multi-artist validation pinned by unit tests and the module proven against the real wasmi conformance runner (8 checks).** **Wave 2.0: workspace bumped to Blood 0.0.22; `plugins/ytm/` added with `common.blood` — the shared foundation (constants, wire types, JSON helpers, HTTP wrappers, error mapping, R2 visitorData discipline) for the 4-way parallel Wave 2 fan-out (`search.blood`, `resolve.blood`, `catalog.blood`, `candidates.blood` + `web_recovery.blood`).** The root `workspace.blood` (toolchain 0.0.22) groups `sdk` + `plugins/lrclib` + `plugins/ytm`.
