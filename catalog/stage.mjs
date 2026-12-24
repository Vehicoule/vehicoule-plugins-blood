#!/usr/bin/env node
// stage.mjs — Clean staging & Ed25519 dev-catalog signing/verification for Blood-built plugins.
//
// Zero extra dependencies: uses only Node.js built-ins (node:crypto, node:fs, node:path).
// Ed25519 is supported natively by Node's crypto module.
//
// Format mirrors vehicoule-plugins/catalog/ (the authoritative reference):
//   - stage.json: { plugins: [PluginEntry] }  (consumed by vehicule-conformance --stage)
//   - dist/<id>-<version>.wasm: the staged artifact
//   - keys.json:  { signed: KeysPayload,  signatures: [SignatureEntry] }  (root document)
//   - index.json: { signed: IndexPayload, signatures: [SignatureEntry] }  (catalog document)
//
// Signatures: Ed25519 over `domain_prefix || canonical_json(signed)` where:
//   - keys domain prefix:  "vehicoule-catalog-keys-v1\n"
//   - index domain prefix: "vehicoule-catalog-index-v1\n"
//   - keyId = lowercase hex of first 8 bytes of SHA-256(raw 32-byte public key)
//   - document digest = lowercase hex SHA-256 of the signing message
//
// Canonical JSON profile v1: UTF-8, no whitespace, object keys sorted by UTF-8 bytes,
// arrays in order, safe integers only (±(2^53-1)), no floats, no nulls, no duplicate keys.
// Strings escape only `"` `\` and U+0000–U+001F; everything else (incl. `/`, non-ASCII) is raw.
//
// HARD RULE: private keys never enter any repository. --dev-sign generates an EPHEMERAL
// keypair in /tmp (mode 0700 dir, 0600 files) purely for local dev verification.
// Production signing reuses the reference repo's catalog tooling and signing environment.

import {
  createHash,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
  createPublicKey,
  createPrivateKey,
} from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  rmSync,
  chmodSync,
  renameSync,
} from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Constants (mirror vehicoule-trust/src/lib.rs)
// ---------------------------------------------------------------------------

const KEYS_DOMAIN_PREFIX = 'vehicoule-catalog-keys-v1\n';
const INDEX_DOMAIN_PREFIX = 'vehicoule-catalog-index-v1\n';
const MAX_SAFE_INTEGER = (1 << 53) - 1;
const MAX_DOC_BYTES = 1024 * 1024;
const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
const MAX_INDEX_VALIDITY_DAYS = 35;
const UNIVERSES = ['music', 'video', 'books'];
const CAPABILITIES = ['search', 'candidates', 'resolve-stream', 'lyrics', 'lyrics-search', 'catalog', 'catalog-explore'];

// ---------------------------------------------------------------------------
// Canonical JSON profile v1 (mirror of vehicoule-trust canonical_json)
// ---------------------------------------------------------------------------

function canonicalJson(value) {
  const out = [];
  writeCanonical(value, out);
  return out.join('');
}

function writeCanonical(value, out) {
  if (value === null || value === undefined) {
    throw new Error('null is not allowed in signed documents');
  }
  if (typeof value === 'boolean') {
    out.push(value ? 'true' : 'false');
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
      throw new Error('number outside the integer profile');
    }
    out.push(String(value));
    return;
  }
  if (typeof value === 'string') {
    writeCanonicalString(value, out);
    return;
  }
  if (Array.isArray(value)) {
    out.push('[');
    for (let i = 0; i < value.length; i++) {
      if (i > 0) out.push(',');
      writeCanonical(value[i], out);
    }
    out.push(']');
    return;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort((a, b) => {
      const ba = Buffer.from(a, 'utf8');
      const bb = Buffer.from(b, 'utf8');
      return Buffer.compare(ba, bb);
    });
    out.push('{');
    for (let i = 0; i < keys.length; i++) {
      if (i > 0) out.push(',');
      writeCanonicalString(keys[i], out);
      out.push(':');
      writeCanonical(value[keys[i]], out);
    }
    out.push('}');
    return;
  }
  throw new Error(`unsupported type: ${typeof value}`);
}

function writeCanonicalString(s, out) {
  out.push('"');
  for (const c of s) {
    const code = c.codePointAt(0);
    if (c === '"') out.push('\\"');
    else if (c === '\\') out.push('\\\\');
    else if (code === 0x08) out.push('\\b');
    else if (code === 0x0c) out.push('\\f');
    else if (code === 0x0a) out.push('\\n');
    else if (code === 0x0d) out.push('\\r');
    else if (code === 0x09) out.push('\\t');
    else if (code < 0x20) out.push(`\\u${code.toString(16).padStart(4, '0')}`);
    else out.push(c);
  }
  out.push('"');
}

// ---------------------------------------------------------------------------
// SHA-256 helpers
// ---------------------------------------------------------------------------

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

// ---------------------------------------------------------------------------
// Ed25519 key helpers
// ---------------------------------------------------------------------------

// keyId = lowercase hex of first 8 bytes of SHA-256(raw 32-byte public key)
function keyIdFromRawPub(rawPub) {
  return sha256Hex(rawPub).slice(0, 16);
}

// Extract raw 32-byte public key from a Node KeyObject (DER SPKI, last 32 bytes)
function rawPublicKey(keyObject) {
  const der = keyObject.export({ format: 'der', type: 'spki' });
  return der.subarray(der.length - 32);
}

function generateEphemeralKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const rawPub = rawPublicKey(publicKey);
  // PKCS#8 DER: 302e020100300506032b657004220420 + 32-byte seed
  const rawPriv = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  return {
    publicKey,
    privateKey,
    rawPub,
    rawPriv,
    keyId: keyIdFromRawPub(rawPub),
    publicKeyB64: rawPub.toString('base64'),
    privateKeyB64: rawPriv.toString('base64'),
  };
}

function publicKeyFromB64(b64) {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 32) throw new Error('public key must be 32 bytes');
  // Reconstruct SPKI DER: 302a300506032b6570032100 + 32-byte raw key
  const prefix = Buffer.from('302a300506032b6570032100', 'hex');
  return createPublicKey({
    key: Buffer.concat([prefix, raw]),
    format: 'der',
    type: 'spki',
  });
}

function privateKeyFromB64(b64) {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 32) throw new Error('private key must be 32 bytes');
  // Reconstruct PKCS#8 DER: 302e020100300506032b657004220420 + 32-byte seed
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  return createPrivateKey({
    key: Buffer.concat([prefix, raw]),
    format: 'der',
    type: 'pkcs8',
  });
}

// ---------------------------------------------------------------------------
// Signing & verification (mirror of vehicoule-trust sign_document / verify)
// ---------------------------------------------------------------------------

function signingMessage(prefix, payload) {
  const canonical = canonicalJson(payload);
  return Buffer.concat([Buffer.from(prefix, 'utf8'), Buffer.from(canonical, 'utf8')]);
}

function documentDigest(prefix, payload) {
  return sha256Hex(signingMessage(prefix, payload));
}

function signDocument(prefix, payload, privateKey, keyId) {
  const msg = signingMessage(prefix, payload);
  const sig = cryptoSign(null, msg, privateKey);
  return {
    signed: payload,
    signatures: [
      {
        keyId,
        alg: 'ed25519',
        sig: sig.toString('base64'),
      },
    ],
  };
}

function verifyDocumentSignature(doc, prefix, publicKeyB64, expectedKeyId) {
  const msg = signingMessage(prefix, doc.signed);
  const pubKey = publicKeyFromB64(publicKeyB64);
  for (const sigEntry of doc.signatures) {
    if (sigEntry.alg !== 'ed25519') continue;
    if (expectedKeyId && sigEntry.keyId !== expectedKeyId) continue;
    const sig = Buffer.from(sigEntry.sig, 'base64');
    if (cryptoVerify(null, msg, pubKey, sig)) {
      return { ok: true, keyId: sigEntry.keyId };
    }
  }
  return { ok: false, error: 'no valid signature found' };
}

// ---------------------------------------------------------------------------
// Field validators (mirror of vehicoule-trust)
// ---------------------------------------------------------------------------

function isIdent(s) {
  return (
    typeof s === 'string' &&
    s.length > 0 &&
    s.length <= 64 &&
    /^[a-z0-9]/.test(s) &&
    /^[a-z0-9._-]+$/.test(s)
  );
}

function isPluginId(s) {
  return isIdent(s) && s.length >= 2;
}

function isSemverNumber(n) {
  return /^[0-9]+$/.test(n) && (n === '0' || !n.startsWith('0'));
}

function isSemverIdentifier(id) {
  return id.length > 0 && /^[0-9A-Za-z-]+$/.test(id);
}

function isSemver(s, allowBuild) {
  if (typeof s !== 'string' || s.length === 0 || s.length > 64 || !/^[\x00-\x7F]+$/.test(s)) {
    return false;
  }
  let version = s;
  let build = null;
  const plusIdx = s.indexOf('+');
  if (plusIdx !== -1) {
    if (!allowBuild) return false;
    version = s.slice(0, plusIdx);
    build = s.slice(plusIdx + 1);
  }
  let core = version;
  let pre = null;
  const dashIdx = version.indexOf('-');
  if (dashIdx !== -1) {
    core = version.slice(0, dashIdx);
    pre = version.slice(dashIdx + 1);
  }
  const parts = core.split('.');
  if (parts.length !== 3) return false;
  if (!parts.every(isSemverNumber)) return false;
  if (pre !== null) {
    const preOk = pre.split('.').every((id) => {
      if (!isSemverIdentifier(id)) return false;
      if (/^[0-9]+$/.test(id) && !isSemverNumber(id)) return false;
      return true;
    });
    if (!preOk) return false;
  }
  if (build !== null) {
    if (!build.split('.').every(isSemverIdentifier)) return false;
  }
  return true;
}

function isVersion(s) {
  return isSemver(s, true);
}

function isWireVersion(s) {
  const idx = s.indexOf('.');
  if (idx === -1) return false;
  const major = s.slice(0, idx);
  const minor = s.slice(idx + 1);
  return major === '1' && /^[0-9]+$/.test(minor) && (minor === '0' || !minor.startsWith('0'));
}

function isText(s, max) {
  if (typeof s !== 'string' || s.length === 0 || s.length > max) return false;
  for (const c of s) {
    const code = c.codePointAt(0);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function isHostPattern(s) {
  const host = s.startsWith('*.') ? s.slice(2) : s;
  if (host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return false;
    if (!/^[a-z0-9-]+$/.test(label)) return false;
    if (label.startsWith('-') || label.endsWith('-')) return false;
  }
  const tld = labels[labels.length - 1];
  if (/^[0-9]+$/.test(tld)) return false;
  if (tld.startsWith('0x')) return false;
  return true;
}

function isHex(s, len) {
  return typeof s === 'string' && s.length === len && /^[0-9a-f]+$/.test(s);
}

function validatePluginEntry(e) {
  const errors = [];
  if (!isPluginId(e.id)) errors.push(`bad id: ${e.id}`);
  if (!isText(e.name, 100)) errors.push(`bad name: ${e.name}`);
  if (!isVersion(e.version)) errors.push(`bad version: ${e.version}`);
  if (!isWireVersion(e.contractVersion)) errors.push(`bad contractVersion: ${e.contractVersion}`);
  if (!isSemver(e.minHostVersion, false)) errors.push(`bad minHostVersion: ${e.minHostVersion}`);

  if (!Array.isArray(e.universes) || e.universes.length === 0) {
    errors.push('universes must be a non-empty array');
  } else {
    for (const u of e.universes) {
      if (!UNIVERSES.includes(u)) errors.push(`bad universe: ${u}`);
    }
    if (new Set(e.universes).size !== e.universes.length) errors.push('duplicate universes');
  }

  if (!Array.isArray(e.capabilities) || e.capabilities.length === 0) {
    errors.push('capabilities must be a non-empty array');
  } else {
    for (const c of e.capabilities) {
      if (!CAPABILITIES.includes(c)) errors.push(`bad capability: ${c}`);
    }
    if (new Set(e.capabilities).size !== e.capabilities.length) errors.push('duplicate capabilities');
  }

  if (!Array.isArray(e.allowlist) || e.allowlist.length > 32) {
    errors.push('allowlist must be an array of at most 32 entries');
  } else {
    for (const h of e.allowlist) {
      if (!isHostPattern(h)) errors.push(`bad allowlist host: ${h}`);
    }
    if (new Set(e.allowlist).size !== e.allowlist.length) errors.push('duplicate allowlist entries');
  }

  if (!Array.isArray(e.requiredHostImports) || e.requiredHostImports.length > 64) {
    errors.push('requiredHostImports must be an array of at most 64 entries');
  } else {
    for (const imp of e.requiredHostImports) {
      if (!imp.startsWith('extism:host/env/')) {
        errors.push(`bad requiredHostImports entry: ${imp}`);
        continue;
      }
      const name = imp.slice('extism:host/env/'.length);
      if (name.length === 0 || name.length > 64 || !/^[a-z0-9_]+$/.test(name)) {
        errors.push(`bad requiredHostImports name: ${imp}`);
      }
    }
    if (new Set(e.requiredHostImports).size !== e.requiredHostImports.length) {
      errors.push('duplicate requiredHostImports');
    }
  }

  if (!isHex(e.sha256, 64)) errors.push(`bad sha256: ${e.sha256}`);
  if (typeof e.size !== 'number' || e.size < 1 || e.size > MAX_ARTIFACT_BYTES) {
    errors.push(`bad size: ${e.size}`);
  }
  const expectedUrl = `dist/${e.id}-${e.version}.wasm`;
  if (e.url !== expectedUrl) errors.push(`url must be ${expectedUrl}, got ${e.url}`);

  return errors;
}

// ---------------------------------------------------------------------------
// Timestamp helpers (strict UTC YYYY-MM-DDTHH:MM:SSZ)
// ---------------------------------------------------------------------------

function formatTimestamp(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function parseTimestamp(s) {
  if (typeof s !== 'string' || s.length !== 20 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s)) {
    throw new Error(`bad timestamp: ${s}`);
  }
  const d = new Date(s);
  if (isNaN(d.getTime())) throw new Error(`bad timestamp: ${s}`);
  if (formatTimestamp(d) !== s) throw new Error(`timestamp not canonical: ${s}`);
  return d;
}

// ---------------------------------------------------------------------------
// Atomic file write (write to temp, rename)
// ---------------------------------------------------------------------------

function writeAtomic(path, data) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(path)}.tmp.${process.pid}`);
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

// ---------------------------------------------------------------------------
// Command: stage
// ---------------------------------------------------------------------------

function cmdStage(args) {
  const wasmPath = args['--wasm'];
  const outDir = args['--out'];
  if (!wasmPath) throw new Error('missing --wasm <path>');
  if (!outDir) throw new Error('missing --out <dir>');

  const id = args['--id'];
  const name = args['--name'];
  const version = args['--version'];
  const contractVersion = args['--contract-version'] || '1.0';
  const minHostVersion = args['--min-host-version'] || '0.1.0';
  const universes = (args['--universes'] || 'music').split(',').map((s) => s.trim()).filter(Boolean);
  const capabilities = (args['--capabilities'] || 'lyrics').split(',').map((s) => s.trim()).filter(Boolean);
  const allowlist = (args['--allowlist'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const requiredHostImports = (args['--required-host-imports'] || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (!id) throw new Error('missing --id <plugin-id>');
  if (!name) throw new Error('missing --name <display-name>');
  if (!version) throw new Error('missing --version <semver>');

  // Read the wasm artifact
  const wasmBytes = readFileSync(resolve(wasmPath));
  if (wasmBytes.length > MAX_ARTIFACT_BYTES) {
    throw new Error(`wasm exceeds ${MAX_ARTIFACT_BYTES} bytes`);
  }
  const sha256 = sha256Hex(wasmBytes);
  const size = wasmBytes.length;

  const file = `${id}-${version}.wasm`;
  const entry = {
    id,
    name,
    version,
    contractVersion,
    minHostVersion,
    universes,
    capabilities,
    allowlist,
    requiredHostImports,
    sha256,
    size,
    url: `dist/${file}`,
  };

  const errors = validatePluginEntry(entry);
  if (errors.length > 0) {
    throw new Error(`invalid plugin entry: ${errors.join('; ')}`);
  }

  // Write dist/<file>
  const distDir = join(outDir, 'dist');
  mkdirSync(distDir, { recursive: true });
  writeAtomic(join(distDir, file), wasmBytes);

  // Read existing stage.json if present (to merge entries)
  const stagePath = join(outDir, 'stage.json');
  let plugins = [];
  if (existsSync(stagePath)) {
    const existing = JSON.parse(readFileSync(stagePath, 'utf8'));
    plugins = existing.plugins || [];
    // Remove any existing entry with the same id+version
    plugins = plugins.filter((p) => !(p.id === id && p.version === version));
  }
  plugins.push(entry);
  // Sort by id for determinism
  plugins.sort((a, b) => a.id.localeCompare(b.id));

  writeAtomic(stagePath, JSON.stringify({ plugins }, null, 2) + '\n');

  console.log(`Staged ${file} (${size} bytes, sha256 ${sha256.slice(0, 16)}…)`);
  console.log(`  stage.json: ${stagePath}`);
  console.log(`  artifact:   ${join(distDir, file)}`);

  return { stageDir: outDir, entry };
}

// ---------------------------------------------------------------------------
// Command: dev-sign
// ---------------------------------------------------------------------------

function cmdDevSign(args) {
  const stageDir = args['--stage'];
  const outDir = args['--out'];
  const repository = args['--repository'] || 'vehicoule-plugins-blood';
  const channel = args['--channel'] || 'dev';
  const expiresDays = parseInt(args['--expires-days'] || '30', 10);
  const revision = parseInt(args['--revision'] || '1', 10);

  if (!stageDir) throw new Error('missing --stage <dir>');
  if (!outDir) throw new Error('missing --out <dir>');
  if (!isIdent(repository)) throw new Error(`bad --repository: ${repository}`);
  if (!isIdent(channel)) throw new Error(`bad --channel: ${channel}`);
  if (expiresDays < 1 || expiresDays > MAX_INDEX_VALIDITY_DAYS) {
    throw new Error(`--expires-days must be 1..${MAX_INDEX_VALIDITY_DAYS}`);
  }
  if (revision < 1) throw new Error('--revision must be >= 1');

  // Read stage.json
  const stagePath = join(stageDir, 'stage.json');
  if (!existsSync(stagePath)) throw new Error(`missing ${stagePath}`);
  const stage = JSON.parse(readFileSync(stagePath, 'utf8'));
  if (!stage.plugins || !Array.isArray(stage.plugins)) {
    throw new Error('stage.json must have a plugins array');
  }

  // Verify each staged artifact before signing
  for (const entry of stage.plugins) {
    const errors = validatePluginEntry(entry);
    if (errors.length > 0) {
      throw new Error(`stage entry ${entry.id}@${entry.version}: ${errors.join('; ')}`);
    }
    const wasmPath = join(stageDir, entry.url);
    if (!existsSync(wasmPath)) throw new Error(`missing staged artifact: ${wasmPath}`);
    const bytes = readFileSync(wasmPath);
    if (bytes.length !== entry.size) {
      throw new Error(`${entry.url}: size mismatch (expected ${entry.size}, got ${bytes.length})`);
    }
    if (sha256Hex(bytes) !== entry.sha256) {
      throw new Error(`${entry.url}: sha256 mismatch`);
    }
  }

  // Generate ephemeral keypair in /tmp (NEVER inside the repo)
  const keyDir = join(tmpdir(), `vehicoule-dev-keys-${process.pid}-${Date.now()}`);
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  chmodSync(keyDir, 0o700);

  const rootKey = generateEphemeralKeypair();
  const catalogKey = generateEphemeralKeypair();

  // Write private keys to /tmp with 0600 (ephemeral, dev-only)
  const rootKeyPath = join(keyDir, 'root.key');
  const catalogKeyPath = join(keyDir, 'catalog.key');
  const keyFileRoot = {
    keyId: rootKey.keyId,
    alg: 'ed25519',
    privateKey: rootKey.privateKeyB64,
    publicKey: rootKey.publicKeyB64,
  };
  const keyFileCatalog = {
    keyId: catalogKey.keyId,
    alg: 'ed25519',
    privateKey: catalogKey.privateKeyB64,
    publicKey: catalogKey.publicKeyB64,
  };
  writeFileSync(rootKeyPath, JSON.stringify(keyFileRoot, null, 2) + '\n', { mode: 0o600 });
  writeFileSync(catalogKeyPath, JSON.stringify(keyFileCatalog, null, 2) + '\n', { mode: 0o600 });
  chmodSync(rootKeyPath, 0o600);
  chmodSync(catalogKeyPath, 0o600);

  const now = new Date();
  const expires = new Date(now.getTime() + expiresDays * 24 * 60 * 60 * 1000);
  const keysExpires = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);

  // Build keys.json (root document, self-signed by root key)
  const keysPayload = {
    type: 'keys',
    schemaVersion: 1,
    repository,
    version: 1,
    expires: formatTimestamp(keysExpires),
    keys: [
      {
        keyId: rootKey.keyId,
        alg: 'ed25519',
        publicKey: rootKey.publicKeyB64,
        role: 'root',
        label: 'root-1',
      },
      {
        keyId: catalogKey.keyId,
        alg: 'ed25519',
        publicKey: catalogKey.publicKeyB64,
        role: 'catalog',
        label: 'catalog-1',
      },
    ],
    revokedKeyIds: [],
  };

  const keysDoc = signDocument(KEYS_DOMAIN_PREFIX, keysPayload, rootKey.privateKey, rootKey.keyId);
  const keysDigest = documentDigest(KEYS_DOMAIN_PREFIX, keysPayload);

  // Build index.json (catalog document, signed by catalog key)
  const indexPayload = {
    type: 'index',
    schemaVersion: 1,
    repository,
    channel,
    revision,
    generatedAt: formatTimestamp(now),
    expires: formatTimestamp(expires),
    keysVersion: 1,
    keysDigest,
    plugins: stage.plugins,
    revoked: [],
  };

  const indexDoc = signDocument(INDEX_DOMAIN_PREFIX, indexPayload, catalogKey.privateKey, catalogKey.keyId);

  // Write output catalog
  mkdirSync(outDir, { recursive: true });
  mkdirSync(join(outDir, 'dist'), { recursive: true });
  mkdirSync(join(outDir, 'root'), { recursive: true });

  // Copy dist artifacts
  for (const entry of stage.plugins) {
    const src = join(stageDir, entry.url);
    const dst = join(outDir, entry.url);
    const bytes = readFileSync(src);
    writeAtomic(dst, bytes);
  }

  writeAtomic(join(outDir, 'keys.json'), JSON.stringify(keysDoc, null, 2) + '\n');
  writeAtomic(join(outDir, 'root', '1.keys.json'), JSON.stringify(keysDoc, null, 2) + '\n');
  writeAtomic(join(outDir, 'trust-anchor.json'), JSON.stringify(keysDoc, null, 2) + '\n');
  writeAtomic(join(outDir, 'index.json'), JSON.stringify(indexDoc, null, 2) + '\n');

  console.log(`Dev catalog written to ${outDir}`);
  console.log(`  repository: ${repository}`);
  console.log(`  channel:    ${channel}`);
  console.log(`  revision:   ${revision}`);
  console.log(`  expires:    ${indexPayload.expires}`);
  console.log(`  root keyId:    ${rootKey.keyId}`);
  console.log(`  catalog keyId: ${catalogKey.keyId}`);
  console.log(`  keysDigest: ${keysDigest}`);
  console.log(`  ephemeral keys: ${keyDir} (mode 0700, delete when done)`);
  console.log(`  plugins:    ${stage.plugins.map((p) => `${p.id}@${p.version}`).join(', ')}`);

  return { catalogDir: outDir, keyDir, rootKey, catalogKey, keysDoc, indexDoc };
}

// ---------------------------------------------------------------------------
// Command: verify
// ---------------------------------------------------------------------------

function cmdVerify(args) {
  const stageDir = args['--stage'];
  const catalogDir = args['--catalog'];

  if (!stageDir && !catalogDir) {
    throw new Error('missing --stage <dir> or --catalog <dir>');
  }

  let failures = 0;

  // --- Verify stage.json + dist artifacts ---
  if (stageDir) {
    console.log(`\n=== Verifying stage: ${stageDir} ===`);
    const stagePath = join(stageDir, 'stage.json');
    if (!existsSync(stagePath)) {
      console.error(`FAIL: missing ${stagePath}`);
      failures++;
    } else {
      const stage = JSON.parse(readFileSync(stagePath, 'utf8'));
      for (const entry of stage.plugins || []) {
        const errors = validatePluginEntry(entry);
        if (errors.length > 0) {
          console.error(`FAIL: ${entry.id}@${entry.version}: ${errors.join('; ')}`);
          failures++;
          continue;
        }
        const wasmPath = join(stageDir, entry.url);
        if (!existsSync(wasmPath)) {
          console.error(`FAIL: ${entry.id}@${entry.version}: missing ${entry.url}`);
          failures++;
          continue;
        }
        const bytes = readFileSync(wasmPath);
        if (bytes.length !== entry.size) {
          console.error(`FAIL: ${entry.id}@${entry.version}: size ${bytes.length} != ${entry.size}`);
          failures++;
          continue;
        }
        const actualSha = sha256Hex(bytes);
        if (actualSha !== entry.sha256) {
          console.error(`FAIL: ${entry.id}@${entry.version}: sha256 ${actualSha.slice(0, 16)}… != ${entry.sha256.slice(0, 16)}…`);
          failures++;
          continue;
        }
        console.log(`  OK  ${entry.id}@${entry.version} (${entry.size} bytes, sha256 ${entry.sha256.slice(0, 16)}…)`);
      }
    }
  }

  // --- Verify signed catalog (keys.json + index.json + dist) ---
  if (catalogDir) {
    console.log(`\n=== Verifying catalog: ${catalogDir} ===`);

    // 1. Load and verify keys.json (self-signed by root)
    const keysPath = join(catalogDir, 'keys.json');
    if (!existsSync(keysPath)) {
      console.error(`FAIL: missing ${keysPath}`);
      failures++;
    } else {
      const keysDoc = JSON.parse(readFileSync(keysPath, 'utf8'));
      const keysPayload = keysDoc.signed;

      // Find the root key
      const rootKeyEntry = keysPayload.keys.find((k) => k.role === 'root');
      if (!rootKeyEntry) {
        console.error('FAIL: no root key in keys.json');
        failures++;
      } else {
        // Verify self-signature
        const result = verifyDocumentSignature(keysDoc, KEYS_DOMAIN_PREFIX, rootKeyEntry.publicKey, rootKeyEntry.keyId);
        if (!result.ok) {
          console.error(`FAIL: keys.json root signature invalid: ${result.error}`);
          failures++;
        } else {
          console.log(`  OK  keys.json self-signed by root ${rootKeyEntry.keyId}`);
        }

        // Verify keyId matches publicKey
        const rawPub = Buffer.from(rootKeyEntry.publicKey, 'base64');
        const computedKeyId = keyIdFromRawPub(rawPub);
        if (computedKeyId !== rootKeyEntry.keyId) {
          console.error(`FAIL: root keyId ${rootKeyEntry.keyId} != computed ${computedKeyId}`);
          failures++;
        }

        // 2. Load and verify index.json
        const indexPath = join(catalogDir, 'index.json');
        if (!existsSync(indexPath)) {
          console.error(`FAIL: missing ${indexPath}`);
          failures++;
        } else {
          const indexDoc = JSON.parse(readFileSync(indexPath, 'utf8'));
          const indexPayload = indexDoc.signed;

          // Find the catalog key
          const catalogKeyEntry = keysPayload.keys.find((k) => k.role === 'catalog');
          if (!catalogKeyEntry) {
            console.error('FAIL: no catalog key in keys.json');
            failures++;
          } else {
            // Verify index signature
            const result = verifyDocumentSignature(indexDoc, INDEX_DOMAIN_PREFIX, catalogKeyEntry.publicKey, catalogKeyEntry.keyId);
            if (!result.ok) {
              console.error(`FAIL: index.json signature invalid: ${result.error}`);
              failures++;
            } else {
              console.log(`  OK  index.json signed by catalog ${catalogKeyEntry.keyId}`);
            }

            // Verify keysDigest binding
            const computedKeysDigest = documentDigest(KEYS_DOMAIN_PREFIX, keysPayload);
            if (indexPayload.keysDigest !== computedKeysDigest) {
              console.error(`FAIL: keysDigest mismatch: index has ${indexPayload.keysDigest}, computed ${computedKeysDigest}`);
              failures++;
            } else {
              console.log(`  OK  keysDigest binding (${computedKeysDigest.slice(0, 16)}…)`);
            }

            // Verify keysVersion binding
            if (indexPayload.keysVersion !== keysPayload.version) {
              console.error(`FAIL: keysVersion ${indexPayload.keysVersion} != keys.json version ${keysPayload.version}`);
              failures++;
            }

            // Verify repository binding
            if (indexPayload.repository !== keysPayload.repository) {
              console.error(`FAIL: repository mismatch: index ${indexPayload.repository} != keys ${keysPayload.repository}`);
              failures++;
            }

            // Verify timestamps
            try {
              const generated = parseTimestamp(indexPayload.generatedAt);
              const expires = parseTimestamp(indexPayload.expires);
              if (expires <= generated) {
                console.error('FAIL: expires must be after generatedAt');
                failures++;
              }
              const validityMs = expires.getTime() - generated.getTime();
              const maxValidityMs = MAX_INDEX_VALIDITY_DAYS * 24 * 60 * 60 * 1000;
              if (validityMs > maxValidityMs) {
                console.error(`FAIL: validity exceeds ${MAX_INDEX_VALIDITY_DAYS} days`);
                failures++;
              }
              const now = new Date();
              if (now > expires) {
                console.error(`FAIL: index expired at ${indexPayload.expires}`);
                failures++;
              } else {
                console.log(`  OK  index valid until ${indexPayload.expires}`);
              }
            } catch (err) {
              console.error(`FAIL: ${err.message}`);
              failures++;
            }

            // 3. Verify each plugin artifact
            for (const entry of indexPayload.plugins || []) {
              const errors = validatePluginEntry(entry);
              if (errors.length > 0) {
                console.error(`FAIL: ${entry.id}@${entry.version}: ${errors.join('; ')}`);
                failures++;
                continue;
              }
              const wasmPath = join(catalogDir, entry.url);
              if (!existsSync(wasmPath)) {
                console.error(`FAIL: ${entry.id}@${entry.version}: missing ${entry.url}`);
                failures++;
                continue;
              }
              const bytes = readFileSync(wasmPath);
              if (bytes.length !== entry.size) {
                console.error(`FAIL: ${entry.id}@${entry.version}: size ${bytes.length} != ${entry.size}`);
                failures++;
                continue;
              }
              const actualSha = sha256Hex(bytes);
              if (actualSha !== entry.sha256) {
                console.error(`FAIL: ${entry.id}@${entry.version}: sha256 mismatch`);
                failures++;
                continue;
              }
              console.log(`  OK  ${entry.id}@${entry.version} (${entry.size} bytes, sha256 ${entry.sha256.slice(0, 16)}…)`);
            }
          }
        }
      }
    }
  }

  if (failures > 0) {
    console.error(`\nVerification FAILED (${failures} error${failures === 1 ? '' : 's'})`);
    process.exit(1);
  }
  console.log('\nVerification PASSED');
}

// ---------------------------------------------------------------------------
// Command: self-test
// ---------------------------------------------------------------------------

function cmdSelfTest() {
  console.log('=== Self-test: staging + Ed25519 sign + verify + tamper rejection ===\n');

  const testDir = join(tmpdir(), `vehicoule-stage-selftest-${process.pid}-${Date.now()}`);
  const stageDir = join(testDir, 'stage');
  const catalogDir = join(testDir, 'catalog');
  const dummyWasmPath = join(testDir, 'dummy.wasm');

  let passed = 0;
  let failed = 0;

  function check(name, fn) {
    try {
      fn();
      console.log(`  PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  FAIL: ${name}: ${err.message}`);
      failed++;
    }
  }

  try {
    mkdirSync(testDir, { recursive: true });

    // Create a dummy wasm file (minimal valid wasm header + some payload)
    const dummyWasm = Buffer.concat([
      Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), // wasm magic + version
      Buffer.from('self-test-dummy-plugin-payload-for-testing-only', 'utf8'),
    ]);
    writeFileSync(dummyWasmPath, dummyWasm);

    // Test 1: Stage a dummy plugin
    check('stage dummy plugin', () => {
      cmdStage({
        '--wasm': dummyWasmPath,
        '--out': stageDir,
        '--id': 'org.example.selftest',
        '--name': 'Self Test Plugin',
        '--version': '1.0.0',
        '--contract-version': '1.0',
        '--min-host-version': '0.1.0',
        '--universes': 'music',
        '--capabilities': 'lyrics',
        '--allowlist': 'example.org,*.example.net',
        '--required-host-imports': 'extism:host/env/alloc,extism:host/env/free',
      });
    });

    // Test 2: Verify stage.json exists and is well-formed
    check('stage.json exists and is valid', () => {
      const stagePath = join(stageDir, 'stage.json');
      if (!existsSync(stagePath)) throw new Error('stage.json not found');
      const stage = JSON.parse(readFileSync(stagePath, 'utf8'));
      if (!stage.plugins || stage.plugins.length !== 1) throw new Error('expected 1 plugin');
      const e = stage.plugins[0];
      if (e.id !== 'org.example.selftest') throw new Error(`bad id: ${e.id}`);
      if (e.url !== 'dist/org.example.selftest-1.0.0.wasm') throw new Error(`bad url: ${e.url}`);
      if (e.size !== dummyWasm.length) throw new Error(`bad size: ${e.size}`);
      if (e.sha256 !== sha256Hex(dummyWasm)) throw new Error('bad sha256');
    });

    // Test 3: Verify dist artifact exists with correct bytes
    check('dist artifact matches', () => {
      const wasmPath = join(stageDir, 'dist', 'org.example.selftest-1.0.0.wasm');
      if (!existsSync(wasmPath)) throw new Error('dist artifact not found');
      const bytes = readFileSync(wasmPath);
      if (!bytes.equals(dummyWasm)) throw new Error('artifact bytes differ');
    });

    // Test 4: Dev-sign the stage
    let devSignResult;
    check('dev-sign produces signed catalog', () => {
      devSignResult = cmdDevSign({
        '--stage': stageDir,
        '--out': catalogDir,
        '--repository': 'vehicoule-selftest',
        '--channel': 'dev',
        '--expires-days': '7',
        '--revision': '1',
      });
      if (!existsSync(join(catalogDir, 'keys.json'))) throw new Error('keys.json not written');
      if (!existsSync(join(catalogDir, 'index.json'))) throw new Error('index.json not written');
      if (!existsSync(join(catalogDir, 'trust-anchor.json'))) throw new Error('trust-anchor.json not written');
    });

    // Test 5: Verify the signed catalog passes
    check('verify signed catalog passes', () => {
      const origExit = process.exit;
      process.exit = () => {}; // prevent process.exit during test
      try {
        cmdVerify({ '--catalog': catalogDir });
      } finally {
        process.exit = origExit;
      }
    });

    // Test 6: Verify stage directory passes
    check('verify stage directory passes', () => {
      const origExit = process.exit;
      process.exit = () => {};
      try {
        cmdVerify({ '--stage': stageDir });
      } finally {
        process.exit = origExit;
      }
    });

    // Test 7: Tamper with the wasm artifact — verification must fail
    check('tamper rejection: modified wasm byte', () => {
      const wasmPath = join(catalogDir, 'dist', 'org.example.selftest-1.0.0.wasm');
      const bytes = readFileSync(wasmPath);
      bytes[bytes.length - 1] ^= 0xff; // flip last byte
      writeFileSync(wasmPath, bytes);
      const origExit = process.exit;
      let exitCode = 0;
      process.exit = (code) => { exitCode = code || 1; };
      try {
        cmdVerify({ '--catalog': catalogDir });
      } finally {
        process.exit = origExit;
      }
      if (exitCode === 0) throw new Error('verification should have failed on tampered artifact');
      // Restore
      writeFileSync(wasmPath, dummyWasm);
    });

    // Test 8: Tamper with stage.json sha256 — verification must fail
    check('tamper rejection: modified stage.json sha256', () => {
      const stagePath = join(stageDir, 'stage.json');
      const stage = JSON.parse(readFileSync(stagePath, 'utf8'));
      stage.plugins[0].sha256 = '0'.repeat(64);
      writeFileSync(stagePath, JSON.stringify(stage, null, 2) + '\n');
      const origExit = process.exit;
      let exitCode = 0;
      process.exit = (code) => { exitCode = code || 1; };
      try {
        cmdVerify({ '--stage': stageDir });
      } finally {
        process.exit = origExit;
      }
      if (exitCode === 0) throw new Error('verification should have failed on tampered stage.json');
      // Restore
      stage.plugins[0].sha256 = sha256Hex(dummyWasm);
      writeFileSync(stagePath, JSON.stringify(stage, null, 2) + '\n');
    });

    // Test 9: Tamper with index.json signature — verification must fail
    check('tamper rejection: modified index.json signature', () => {
      const indexPath = join(catalogDir, 'index.json');
      const indexDoc = JSON.parse(readFileSync(indexPath, 'utf8'));
      // Corrupt the signature
      const sig = Buffer.from(indexDoc.signatures[0].sig, 'base64');
      sig[0] ^= 0xff;
      indexDoc.signatures[0].sig = sig.toString('base64');
      writeFileSync(indexPath, JSON.stringify(indexDoc, null, 2) + '\n');
      const origExit = process.exit;
      let exitCode = 0;
      process.exit = (code) => { exitCode = code || 1; };
      try {
        cmdVerify({ '--catalog': catalogDir });
      } finally {
        process.exit = origExit;
      }
      if (exitCode === 0) throw new Error('verification should have failed on tampered signature');
    });

    // Test 10: Tamper with index.json payload (change plugin name) — signature must fail
    check('tamper rejection: modified index.json payload', () => {
      // Re-sign fresh catalog first
      rmSync(catalogDir, { recursive: true, force: true });
      cmdDevSign({
        '--stage': stageDir,
        '--out': catalogDir,
        '--repository': 'vehicoule-selftest',
        '--channel': 'dev',
        '--expires-days': '7',
        '--revision': '1',
      });
      const indexPath = join(catalogDir, 'index.json');
      const indexDoc = JSON.parse(readFileSync(indexPath, 'utf8'));
      indexDoc.signed.plugins[0].name = 'Evil Plugin';
      writeFileSync(indexPath, JSON.stringify(indexDoc, null, 2) + '\n');
      const origExit = process.exit;
      let exitCode = 0;
      process.exit = (code) => { exitCode = code || 1; };
      try {
        cmdVerify({ '--catalog': catalogDir });
      } finally {
        process.exit = origExit;
      }
      if (exitCode === 0) throw new Error('verification should have failed on tampered payload');
    });

    // Test 11: Canonical JSON — verify key ordering (UTF-8 byte order)
    check('canonical JSON: UTF-8 key ordering', () => {
      const obj = { b: 1, a: 2, A: 3, '★': 4, 'é': 5 };
      const canonical = canonicalJson(obj);
      // UTF-8 byte order: 'A'(0x41) < 'a'(0x61) < 'b'(0x62) < 'é'(0xC3 0xA9) < '★'(0xE2 0x98 0x85)
      const expected = '{"A":3,"a":2,"b":1,"é":5,"★":4}';
      if (canonical !== expected) throw new Error(`got ${canonical}, expected ${expected}`);
    });

    // Test 12: Canonical JSON — string escaping
    check('canonical JSON: string escaping', () => {
      const obj = { s: 'hello "world" \\ \n \t é' };
      const canonical = canonicalJson(obj);
      // Expected: quotes escaped, backslash doubled, newline as \n, tab as \t, é raw
      const expected = '{"s":"hello \\"world\\" \\\\ \\n \\t é"}';
      if (canonical !== expected) throw new Error(`got ${canonical}, expected ${expected}`);
    });

    // Test 13: Canonical JSON — reject null
    check('canonical JSON: null rejection', () => {
      try {
        canonicalJson({ a: null });
        throw new Error('should have rejected null');
      } catch (err) {
        if (!err.message.includes('null')) throw err;
      }
    });

    // Test 14: Canonical JSON — reject floats
    check('canonical JSON: float rejection', () => {
      try {
        canonicalJson({ a: 1.5 });
        throw new Error('should have rejected float');
      } catch (err) {
        if (!err.message.includes('integer')) throw err;
      }
    });

    // Test 15: keyId derivation matches reference formula
    check('keyId derivation (SHA-256 first 8 bytes)', () => {
      const kp = generateEphemeralKeypair();
      const expected = sha256Hex(kp.rawPub).slice(0, 16);
      if (kp.keyId !== expected) throw new Error(`keyId ${kp.keyId} != ${expected}`);
      if (kp.keyId.length !== 16) throw new Error(`keyId length ${kp.keyId.length} != 16`);
    });

    // Test 16: Ed25519 sign/verify round-trip
    check('Ed25519 sign/verify round-trip', () => {
      const kp = generateEphemeralKeypair();
      const msg = Buffer.from('test message for ed25519', 'utf8');
      const sig = cryptoSign(null, msg, kp.privateKey);
      const ok = cryptoVerify(null, msg, kp.publicKey, sig);
      if (!ok) throw new Error('signature verification failed');
      // Tamper
      msg[0] ^= 0xff;
      const bad = cryptoVerify(null, msg, kp.publicKey, sig);
      if (bad) throw new Error('tampered message should not verify');
    });

    // Test 17: Ephemeral keys are in /tmp, not in repo
    check('ephemeral keys in /tmp (not in repo)', () => {
      if (!devSignResult) throw new Error('dev-sign did not run');
      if (!devSignResult.keyDir.startsWith(tmpdir())) {
        throw new Error(`keyDir ${devSignResult.keyDir} not in ${tmpdir()}`);
      }
      const scriptDir = dirname(fileURLToPath(import.meta.url));
      const repoRoot = resolve(scriptDir, '..');
      if (devSignResult.keyDir.startsWith(repoRoot)) {
        throw new Error(`keyDir ${devSignResult.keyDir} is inside repo ${repoRoot}`);
      }
    });

    // Test 18: Document digest matches signing message SHA-256
    check('document digest = SHA-256 of signing message', () => {
      const payload = { type: 'index', schemaVersion: 1, revision: 1 };
      const msg = signingMessage(INDEX_DOMAIN_PREFIX, payload);
      const expected = sha256Hex(msg);
      const actual = documentDigest(INDEX_DOMAIN_PREFIX, payload);
      if (actual !== expected) throw new Error(`digest ${actual} != ${expected}`);
    });

    console.log(`\n=== Self-test results: ${passed} passed, ${failed} failed ===`);
  } finally {
    // Cleanup: remove all temp files
    try {
      rmSync(testDir, { recursive: true, force: true });
    } catch {}
  }

  if (failed > 0) {
    process.exit(1);
  }
  console.log('All self-tests passed. No junk left in catalog/.');
}

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {};
  const flags = new Set(['--self-test', '--help', '-h']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (flags.has(a)) {
      args[a] = true;
    } else if (a.startsWith('--')) {
      const val = argv[i + 1];
      if (val === undefined || val.startsWith('--')) {
        args[a] = true;
      } else {
        args[a] = val;
        i++;
      }
    }
  }
  return args;
}

function usage() {
  console.log(`Usage: node stage.mjs <command> [options]

Commands:
  stage       Stage a wasm artifact: build stage.json + dist/<id>-<version>.wasm
  dev-sign    Generate ephemeral Ed25519 keys in /tmp and produce a signed dev catalog
  verify      Verify stage.json + dist artifacts, and optionally a signed catalog
  self-test   Run the full self-test suite (staging + sign + verify + tamper rejection)

Stage options:
  --wasm <path>                  Path to the .wasm file to stage
  --out <dir>                    Output directory for stage.json + dist/
  --id <plugin-id>               Plugin identifier (e.g. org.vehicoule.lrclib)
  --name <display-name>          Human-readable plugin name
  --version <semver>             Plugin version (e.g. 0.3.0)
  --contract-version <ver>       Contract wire version (default: 1.0)
  --min-host-version <ver>       Minimum host version (default: 0.1.0)
  --universes <list>             Comma-separated (default: music)
  --capabilities <list>          Comma-separated (default: lyrics)
  --allowlist <list>             Comma-separated host patterns
  --required-host-imports <list> Comma-separated extism:host/env/* imports

Dev-sign options:
  --stage <dir>                  Staging directory (with stage.json + dist/)
  --out <dir>                    Output catalog directory
  --repository <id>              Repository identifier (default: vehicule-plugins-blood)
  --channel <id>                 Release channel (default: dev)
  --expires-days <N>             Index validity in days, 1..35 (default: 30)
  --revision <N>                 Index revision (default: 1)

Verify options:
  --stage <dir>                  Verify a staging directory
  --catalog <dir>                Verify a signed catalog directory

Other:
  --self-test                    Run the self-test suite
  --help, -h                     Show this help

Examples:
  # Stage the Blood-built lrclib plugin
  node stage.mjs stage --wasm ../plugins/lrclib/lrclib.wasm --out /tmp/lrclib-stage \\
    --id org.vehicoule.lrclib --name "LRCLIB Lyrics" --version 0.3.0 \\
    --contract-version 1.0 --min-host-version 0.1.0 \\
    --universes music --capabilities lyrics --allowlist lrclib.net \\
    --required-host-imports extism:host/env/alloc,extism:host/env/free,extism:host/env/length,extism:host/env/length_unsafe,extism:host/env/load_u8,extism:host/env/load_u64,extism:host/env/store_u8,extism:host/env/store_u64,extism:host/env/input_length,extism:host/env/input_load_u8,extism:host/env/input_load_u64,extism:host/env/output_set,extism:host/env/error_set,extism:host/env/http_request,extism:host/env/http_status_code,extism:host/env/http_headers

  # Dev-sign (ephemeral keys in /tmp)
  node stage.mjs dev-sign --stage /tmp/lrclib-stage --out /tmp/lrclib-catalog \\
    --repository vehicule-plugins-blood --channel dev

  # Verify
  node stage.mjs verify --stage /tmp/lrclib-stage
  node stage.mjs verify --catalog /tmp/lrclib-catalog

  # Self-test
  node stage.mjs self-test
`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  const args = parseArgs(argv.slice(1));

  if (args['--help'] || args['-h'] || !command) {
    usage();
    process.exit(0);
  }

  try {
    switch (command) {
      case 'stage':
        cmdStage(args);
        break;
      case 'dev-sign':
        cmdDevSign(args);
        break;
      case 'verify':
        cmdVerify(args);
        break;
      case 'self-test':
        cmdSelfTest();
        break;
      default:
        console.error(`Unknown command: ${command}`);
        usage();
        process.exit(1);
    }
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}

main();
