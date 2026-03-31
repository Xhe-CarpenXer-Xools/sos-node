// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Cryptography Module
// Uses Node.js built-in `crypto` — no browser, no Web Crypto API
// ══════════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { CONFIG } from './config.js';

// ── SHA-256 ────────────────────────────────────────────────────────────────

export function sha256(data) {
  const input = typeof data === 'string' ? data : JSON.stringify(canonicalize(data));
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// ── Canonicalization ──────────────────────────────────────────────────────

export function canonicalize(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(canonicalize);
  return Object.keys(obj).sort().reduce((acc, k) => {
    acc[k] = canonicalize(obj[k]);
    return acc;
  }, {});
}

// ── ECDSA P-256 ───────────────────────────────────────────────────────────

export function generateKeypair() {
  const kp = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',   // P-256
    publicKeyEncoding:  { type: 'spki',  format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  return {
    pubHex:  kp.publicKey.toString('hex'),
    privHex: kp.privateKey.toString('hex'),
  };
}

export function signData(privHex, data) {
  const privDer = Buffer.from(privHex, 'hex');
  const privKey = crypto.createPrivateKey({ key: privDer, format: 'der', type: 'pkcs8' });
  const sign = crypto.createSign('SHA256');
  sign.update(typeof data === 'string' ? data : JSON.stringify(data));
  sign.end();
  return sign.sign(privKey, 'hex');
}

export function verifySignature(pubHex, data, sigHex) {
  try {
    const pubDer = Buffer.from(pubHex, 'hex');
    const pubKey = crypto.createPublicKey({ key: pubDer, format: 'der', type: 'spki' });
    const verify = crypto.createVerify('SHA256');
    verify.update(typeof data === 'string' ? data : JSON.stringify(data));
    verify.end();
    return verify.verify(pubKey, Buffer.from(sigHex, 'hex'));
  } catch {
    return false;
  }
}

// ── DID generation from public key ────────────────────────────────────────

export function pubHexToDID(pubHex) {
  // did:key: using multicodec prefix for P-256 (0x1200)
  const keyBytes = Buffer.from(pubHex, 'hex');
  const multicodec = Buffer.concat([Buffer.from([0x12, 0x00]), keyBytes]);
  // Base58btc encode (simplified — using base64url for portability)
  const b64 = multicodec.toString('base64url');
  return `did:key:z${b64}`;
}

// ── AES-GCM-256 ───────────────────────────────────────────────────────────

export function aesEncrypt(keyHex, plaintext) {
  const key = Buffer.from(keyHex, 'hex');
  const iv  = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: enc.toString('hex'),
    iv:         iv.toString('hex'),
    tag:        tag.toString('hex'),
  };
}

export function aesDecrypt(keyHex, ciphertext, ivHex, tagHex) {
  const key  = Buffer.from(keyHex, 'hex');
  const iv   = Buffer.from(ivHex, 'hex');
  const tag  = Buffer.from(tagHex, 'hex');
  const enc  = Buffer.from(ciphertext, 'hex');
  const dec  = crypto.createDecipheriv('aes-256-gcm', key, iv);
  dec.setAuthTag(tag);
  const plain = Buffer.concat([dec.update(enc), dec.final()]);
  return JSON.parse(plain.toString('utf8'));
}

export function generateAESKey() {
  return crypto.randomBytes(32).toString('hex');
}

// ── PBKDF2 Vault ──────────────────────────────────────────────────────────

export function pbkdf2Derive(password, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const key  = crypto.pbkdf2Sync(
    password, salt,
    CONFIG.pbkdf2Iterations,
    32,
    CONFIG.pbkdf2Hash
  );
  return { keyHex: key.toString('hex'), saltHex: salt.toString('hex') };
}

export function wrapKeyWithVault(rawKeyHex, password) {
  const { keyHex: vaultKeyHex, saltHex } = pbkdf2Derive(password);
  const wrapped = aesEncrypt(vaultKeyHex, { key: rawKeyHex });
  return { ...wrapped, saltHex };
}

export function unwrapKeyWithVault(wrappedObj, password) {
  const { keyHex: vaultKeyHex } = pbkdf2Derive(password, wrappedObj.saltHex);
  const result = aesDecrypt(vaultKeyHex, wrappedObj.ciphertext, wrappedObj.iv, wrappedObj.tag);
  return result.key;
}

// ── Merkle Tree ───────────────────────────────────────────────────────────

export function buildMerkleRoot(items) {
  if (!items.length) return sha256('empty');
  let layer = items.map(x =>
    typeof x === 'string' && x.length === 64 ? x : sha256(x)
  );
  while (layer.length > 1) {
    const next = [];
    for (let i = 0; i < layer.length; i += 2) {
      next.push(sha256(layer[i] + (layer[i + 1] || layer[i])));
    }
    layer = next;
  }
  return layer[0];
}

export function merkleProof(items, targetIdx) {
  if (!items.length) return null;
  let layer = items.map(x =>
    typeof x === 'string' && x.length === 64 ? x : sha256(x)
  );
  let idx  = targetIdx;
  const proof = [];
  while (layer.length > 1) {
    const sibling = idx % 2 === 0 ? idx + 1 : idx - 1;
    if (sibling < layer.length) proof.push({ hash: layer[sibling], left: idx % 2 === 1 });
    const next = [];
    for (let i = 0; i < layer.length; i += 2) {
      next.push(sha256(layer[i] + (layer[i + 1] || layer[i])));
    }
    layer = next;
    idx = Math.floor(idx / 2);
  }
  return { root: layer[0], proof };
}

// ── Random utilities ──────────────────────────────────────────────────────

export function randomHex(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function randomId() {
  return crypto.randomBytes(8).toString('hex');
}
