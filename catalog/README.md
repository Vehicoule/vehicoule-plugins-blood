# `catalog/` — signing format notes (no key material in this repo)

Blood-built plugins are published through the **same signed catalog format** as the sibling `vehicoule-plugins` repository. This directory intentionally contains **only this README** — no keys, no signed documents, no `dist/` artifacts are copied here.

## Reference format (authoritative source: `vehicoule-plugins/catalog/`)

- **Documents**: `keys.json` (root document, signed by the root role) and `index.json` (plugin entries, signed by the catalog role), per `contract/schemas/catalog-keys.schema.json` and `catalog-index.schema.json` in the reference repo.
- **Signatures**: Ed25519 `verify_strict` over `domain_prefix || canonical_json(signed)` with prefixes `"vehicoule-catalog-keys-v1\n"` and `"vehicoule-catalog-index-v1\n"`. `keyId` = lowercase hex of the first 8 bytes of `SHA-256(raw 32-byte public key)`; a document digest is the lowercase hex SHA-256 of its signing message.
- **Canonical JSON profile v1**: no duplicate keys, no `null`, safe integers only, UTF-8 key order. Golden vectors: `vehicoule-plugins/catalog/test-vectors/vectors.json` (normative) with the independent Node oracle `independent.mjs`.
- **Trust model (TUF-lite)**: pinned root `trust-anchor.json` embedded in the app at build time; sequential root rotations in `root/<N>.keys.json` dual-signed by `vN` and `vN+1`; catalog index with max 35-day validity, monotonic revision, rollback/future-date rejection; each plugin entry binds `{ id, name, version, contractVersion, minHostVersion, universes, capabilities, allowlist, requiredHostImports, sha256, size, url }` with `url` exactly `dist/<id>-<version>.wasm`.

## Hard rule

**Private signing keys never enter any repository** (reference or this one). The reference repo's `catalog/root/` rotation chain and any root/catalog **private** key material must NEVER be copied into this repo. Private keys live outside any repository (`0700` dir, `0600` file, Unix only), exactly as in the reference release flow. When this repo eventually publishes Blood-built artifacts, it will reuse the reference repo's catalog tooling and signing environment rather than storing any secrets here.
