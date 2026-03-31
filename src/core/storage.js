// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — File-Based Persistence
// Replaces IndexedDB with real filesystem storage in ~/.sovereign-os/
// ══════════════════════════════════════════════════════════════════════════

import fs from 'fs';
import path from 'path';
import { CONFIG } from './config.js';
import { sha256, aesEncrypt, aesDecrypt, generateAESKey } from './crypto.js';

const DATA_DIR  = CONFIG.dataDir;
const SHARD_DIR = path.join(DATA_DIR, 'shards');

// ── Init ──────────────────────────────────────────────────────────────────

export function initStorage() {
  for (const dir of [DATA_DIR, SHARD_DIR]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}

// ── JSON file helpers ─────────────────────────────────────────────────────

export function readJSON(filename, def = null) {
  const fp = path.join(DATA_DIR, filename);
  if (!fs.existsSync(fp)) return def;
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch {
    return def;
  }
}

export function writeJSON(filename, data) {
  const fp = path.join(DATA_DIR, filename);
  fs.writeFileSync(fp, JSON.stringify(data, null, 2), 'utf8');
}

export function appendJSONLine(filename, obj) {
  const fp = path.join(DATA_DIR, filename);
  fs.appendFileSync(fp, JSON.stringify(obj) + '\n', 'utf8');
}

// ── Event log ─────────────────────────────────────────────────────────────

export function loadEventLog() {
  return readJSON(CONFIG.logFile, []);
}

export function saveEventLog(log) {
  writeJSON(CONFIG.logFile, log);
}

// ── State ─────────────────────────────────────────────────────────────────

export function saveState(state) {
  writeJSON(CONFIG.stateFile, state);
}

// ── Identity ─────────────────────────────────────────────────────────────

export function loadIdentity() {
  return readJSON(CONFIG.identityFile, null);
}

export function saveIdentity(identity) {
  writeJSON(CONFIG.identityFile, identity);
}

// ── Known peers ───────────────────────────────────────────────────────────

export function loadKnownPeers() {
  return readJSON(CONFIG.peersFile, []);
}

export function saveKnownPeers(peers) {
  writeJSON(CONFIG.peersFile, peers);
}

// ── Ledger blocks ─────────────────────────────────────────────────────────

export function loadBlocks() {
  return readJSON(CONFIG.blocksFile, []);
}

export function saveBlocks(blocks) {
  writeJSON(CONFIG.blocksFile, blocks);
}

// ── SCMP v2: Content-Addressed Encrypted Shard Store ─────────────────────
// Each shard: key = SHA-256(ciphertext), stored as hex file in shards/

const shardIndex = new Map();   // CID → { keyHex, iv, tag }
const shardMeta  = path.join(DATA_DIR, 'shard-index.json');

export function initShardIndex() {
  if (fs.existsSync(shardMeta)) {
    const idx = JSON.parse(fs.readFileSync(shardMeta, 'utf8'));
    for (const [k, v] of Object.entries(idx)) shardIndex.set(k, v);
  }
}

function flushShardIndex() {
  fs.writeFileSync(shardMeta, JSON.stringify(Object.fromEntries(shardIndex), null, 2), 'utf8');
}

export function shardPut(data) {
  const keyHex = generateAESKey();
  const enc    = aesEncrypt(keyHex, data);
  const cid    = sha256(enc.ciphertext);
  const shardPath = path.join(SHARD_DIR, cid);
  fs.writeFileSync(shardPath, enc.ciphertext, 'utf8');
  shardIndex.set(cid, { keyHex, iv: enc.iv, tag: enc.tag });
  flushShardIndex();
  return cid;
}

export function shardGet(cid) {
  const meta = shardIndex.get(cid);
  if (!meta) return null;
  const shardPath = path.join(SHARD_DIR, cid);
  if (!fs.existsSync(shardPath)) return null;
  const ciphertext = fs.readFileSync(shardPath, 'utf8');
  return aesDecrypt(meta.keyHex, ciphertext, meta.iv, meta.tag);
}

export function shardList() {
  return [...shardIndex.keys()];
}

export function shardDelete(cid) {
  const shardPath = path.join(SHARD_DIR, cid);
  if (fs.existsSync(shardPath)) fs.unlinkSync(shardPath);
  shardIndex.delete(cid);
  flushShardIndex();
}

export function shardStats() {
  let totalBytes = 0;
  for (const cid of shardIndex.keys()) {
    const p = path.join(SHARD_DIR, cid);
    if (fs.existsSync(p)) totalBytes += fs.statSync(p).size;
  }
  return { count: shardIndex.size, bytes: totalBytes };
}
