# `catalog/` — signing format notes (no key material in this repo)

Blood-built plugins are published through the **same signed catalog format** as the sibling `vehicoule-plugins` repository. This directory contains the README and `stage.mjs` (a zero-dependency Node.js staging/signing/verification helper) — no keys, no signed documents, no `dist/` artifacts are committed here.

## Reference format (authoritative source: `vehicoule-plugins/catalog/`)

- **Documents**: `keys.json` (root document, signed by the root role) and `index.json` (plugin entries, signed by the catalog role), per `contract/schemas/catalog-keys.schema.json` and `catalog-index.schema.json` in the reference repo.
- **Signatures**: Ed25519 `verify_strict` over `domain_prefix || canonical_json(signed)` with prefixes `"vehicoule-catalog-keys-v1\n"` and `"vehicoule-catalog-index-v1\n"`. `keyId` = lowercase hex of the first 8 bytes of `SHA-256(raw 32-byte public key)`; a document digest is the lowercase hex SHA-256 of its signing message.
- **Canonical JSON profile v1**: no duplicate keys, no `null`, safe integers only, UTF-8 key order. Golden vectors: `vehicoule-plugins/catalog/test-vectors/vectors.json` (normative) with the independent Node oracle `independent.mjs`.
- **Trust model (TUF-lite)**: pinned root `trust-anchor.json` embedded in the app at build time; sequential root rotations in `root/<N>.keys.json` dual-signed by `vN` and `vN+1`; catalog index with max 35-day validity, monotonic revision, rollback/future-date rejection; each plugin entry binds `{ id, name, version, contractVersion, minHostVersion, universes, capabilities, allowlist, requiredHostImports, sha256, size, url }` with `url` exactly `dist/<id>-<version>.wasm`.

## `stage.mjs` — Wave 3 staging & dev-signing helper

Zero-dependency Node.js script (uses only `node:crypto` for native Ed25519). Validated byte-exact against the reference oracle (`independent.json`): canonical JSON, keyIds, signatures, and digests all match.

### Commands

| Command | Purpose |
|---|---|
| `stage` | Build `stage.json` + `dist/<id>-<version>.wasm` from a built `.wasm` file |
| `dev-sign` | Generate **ephemeral** Ed25519 keys in `/tmp` and produce a signed dev catalog (`keys.json`, `index.json`, `trust-anchor.json`, `root/1.keys.json`, `dist/`) |
| `verify` | Check SHA-256, sizes, Ed25519 signatures, keysDigest binding, and timestamp validity |
| `self-test` | 18-check suite: staging + sign + verify + tamper rejection + canonical JSON vectors |

### Wave 3 assembly — exact usage

```sh
cd catalog/

# 1. Stage the Blood-built lrclib plugin into /tmp (read-only source)
node stage.mjs stage \
  --wasm ../plugins/lrclib/lrclib.wasm \
  --out /tmp/lrclib-stage \
  --id org.vehicoule.lrclib \
  --name "LRCLIB Lyrics" \
  --version 0.3.0 \
  --contract-version 1.0 \
  --min-host-version 0.1.0 \
  --universes music \
  --capabilities lyrics \
  --allowlist lrclib.net \
  --required-host-imports "extism:host/env/alloc,extism:host/env/free,extism:host/env/length,extism:host/env/length_unsafe,extism:host/env/load_u8,extism:host/env/load_u64,extism:host/env/store_u8,extism:host/env/store_u64,extism:host/env/input_length,extism:host/env/input_load_u8,extism:host/env/input_load_u64,extism:host/env/output_set,extism:host/env/error_set,extism:host/env/http_request,extism:host/env/http_status_code,extism:host/env/http_headers"

# 2. Verify the staging directory (SHA-256 + size + field validation)
node stage.mjs verify --stage /tmp/lrclib-stage

# 3. Dev-sign: ephemeral Ed25519 keypair in /tmp (NEVER inside the repo)
node stage.mjs dev-sign \
  --stage /tmp/lrclib-stage \
  --out /tmp/lrclib-catalog \
  --repository vehicule-plugins-blood \
  --channel dev

# 4. Verify the signed catalog (signatures + keysDigest + artifacts + timestamps)
node stage.mjs verify --catalog /tmp/lrclib-catalog

# 5. Run the conformance runner against the staged directory
cargo run --manifest-path /Users/btw/Developer/vehicoule-plugins/conformance/runner/Cargo.toml -- --stage /tmp/lrclib-stage

# 6. Self-test (no args, fully self-contained, leaves no junk)
node stage.mjs self-test
```

### Feeding the conformance runner

The `stage.json` + `dist/` layout produced by `stage` is exactly what `vehicule-conformance --stage <dir>` expects:

```
<stage-dir>/
  stage.json                  # { plugins: [PluginEntry] }
  dist/
    org.vehicoule.lrclib-0.3.0.wasm
```

### Dev catalog layout (from `dev-sign`)

```
<catalog-dir>/
  keys.json                   # root document, self-signed by ephemeral root key
  trust-anchor.json           # same bytes as keys.json (pin for dev verification)
  root/
    1.keys.json               # same bytes as keys.json
  index.json                  # catalog document, signed by ephemeral catalog key
  dist/
    org.vehicoule.lrclib-0.3.0.wasm
```

Ephemeral private keys are written to `/tmp/vehicoule-dev-keys-<pid>-<timestamp>/` with `0700` dir and `0600` files. Delete when done.

## Hard rule

**Private signing keys never enter any repository** (reference or this one). The reference repo's `catalog/root/` rotation chain and any root/catalog **private** key material must NEVER be copied into this repo. Private keys live outside any repository (`0700` dir, `0600` file, Unix only), exactly as in the reference release flow. `--dev-sign` generates **ephemeral** keys in `/tmp` purely for local dev verification — they are not production keys and must not be used for real releases. When this repo eventually publishes Blood-built artifacts, it will reuse the reference repo's catalog tooling and signing environment rather than storing any secrets here.
