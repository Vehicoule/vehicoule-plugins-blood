# vehicoule-catalog-signer

Pure Blood Ed25519 catalog signer/verifier — a standalone Blood `0.0.22` package
mirroring `catalog/stage.mjs` (the Node.js reference oracle) byte-for-byte.

## WARNING: Unaudited pre-alpha crypto

**`std.crypto` (including `std.crypto.ed25519` and `std.crypto.sha256`) is
documented as unaudited pre-alpha in Blood.** This package is suitable for
**dev/experimentation alongside `stage.mjs` only — not for production trust
decisions.** Do not use it to sign or verify real catalog releases. Production
signing reuses the reference repo's catalog tooling and signing environment.

## What it does

Implements the same signing pipeline as `stage.mjs` and the Rust
`vehicoule-trust` crate:

- **Canonical JSON profile v1** (`canonical.blood`): UTF-8, no whitespace,
  object keys sorted by UTF-8 byte order, safe integers only (±(2³⁵−1)), no
  floats, no nulls, no duplicate keys. Strings escape only `"` `\` and
  U+0000–U+001F — everything else (including U+2028/U+2029 and all non-ASCII)
  is emitted as raw UTF-8 bytes. This matches `independent.json` byte-for-byte.

- **Ed25519 signing** (`signer.blood`):
  - Signing message = `domain_prefix || canonical_json(signed_payload)`
  - Keys domain prefix: `"vehicoule-catalog-keys-v1\n"`
  - Index domain prefix: `"vehicoule-catalog-index-v1\n"`
  - `keyId` = lowercase hex of first 8 bytes of SHA-256(raw 32-byte public key)
  - `documentDigest` = lowercase hex SHA-256 of the signing message

## Files

| File | Purpose |
|---|---|
| `package.blood` | Standalone package manifest (toolchain `0.0.22`) |
| `canonical.blood` | `Json` value type + canonical JSON v1 serializer |
| `signer.blood` | `key_id`, `document_digest`, Ed25519 sign/verify, `SignedDocument` |
| `main.blood` | CLI entry point (`self-test`, `verify`) |
| `signer_tests.blood` | 26 byte-exact tests against `independent.json` |

## Usage

```sh
cd catalog/blood_signer
blood check     # type/ownership check
blood test      # run the 26 byte-exact tests
blood lint      # lint (0 findings)
blood build     # build the CLI binary
./signer self-test
```

## Test vectors

`signer_tests.blood` verifies byte-exact parity against
`/Users/btw/Developer/vehicoule-plugins/catalog/test-vectors/independent.json`
(computed by `independent.mjs` — Node canonicalizer + Node Ed25519, independent
of the Rust code). Test seeds: root `[1;32]`, catalog `[4;32]`.

The tests cover:
- Ed25519 public key derivation from seeds (byte-exact)
- `keyId` derivation (byte-exact)
- Canonical JSON of both root (keys) and index payloads (byte-exact, 411 and 668 bytes)
- U+2028 stays raw (not escaped as `\u2028`)
- Document digests (byte-exact)
- Ed25519 signatures (byte-exact, 64 bytes each)
- Signature verification (valid passes)
- Tamper rejection (modified message, modified signature, wrong key, wrong domain prefix)
- Canonical JSON profile edge cases (UTF-8 key ordering, string escaping,
  duplicate key rejection, unsafe integer rejection, safe integer bounds)

## Relationship to stage.mjs

`stage.mjs` remains the reference oracle. This Blood package is a parallel
implementation that must match it byte-for-byte. The test vectors in
`independent.json` were computed independently (Node.js), so matching them
confirms both implementations agree with the spec, not just with each other.
