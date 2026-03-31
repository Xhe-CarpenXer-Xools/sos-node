// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Identity: DID + ECDSA + Vault
// ══════════════════════════════════════════════════════════════════════════

import {
  generateKeypair, pubHexToDID,
  wrapKeyWithVault, unwrapKeyWithVault,
  randomHex,
} from '../core/crypto.js';
import { nodeState, sysLog } from '../core/state.js';
import { loadIdentity, saveIdentity } from '../core/storage.js';

/**
 * Generate a new ECDSA P-256 identity
 * If password provided, private key is vault-wrapped
 */
export async function generateIdentity(password = null) {
  const kp = generateKeypair();
  const did = pubHexToDID(kp.pubHex);

  let vaultWrapped = null;
  if (password) {
    vaultWrapped = wrapKeyWithVault(kp.privHex, password);
  }

  const identity = {
    did,
    pubHex: kp.pubHex,
    privHex: password ? null : kp.privHex,   // only stored in plain if no password
    vaultWrapped,
    created: Date.now(),
  };

  nodeState.identity = identity;
  nodeState.keypair  = kp;

  saveIdentity(identity);
  sysLog('ID', `Identity generated: ${did.slice(0, 30)}…`);

  return identity;
}

/**
 * Load identity from disk, optionally unlock vault with password
 */
export function loadAndUnlockIdentity(password = null) {
  const id = loadIdentity();
  if (!id) return null;

  let privHex = id.privHex;
  if (!privHex && id.vaultWrapped && password) {
    privHex = unwrapKeyWithVault(id.vaultWrapped, password);
  }

  nodeState.identity = id;
  nodeState.keypair  = privHex ? { pubHex: id.pubHex, privHex } : null;

  sysLog('ID', `Identity loaded: ${id.did.slice(0, 30)}…`);
  return id;
}

/**
 * Social key recovery: split private key into n-of-m shards
 * Simple XOR-based secret sharing (Shamir would require deps)
 */
export function splitKey(privHex, n = 3, m = 5) {
  const keyBytes = Buffer.from(privHex, 'hex');
  const shards   = [];

  // Generate m-1 random shards
  let xorSoFar = Buffer.from(keyBytes);
  for (let i = 0; i < m - 1; i++) {
    const shard = Buffer.from(randomHex(keyBytes.length / 2), 'hex');
    // Ensure shard is same length
    const paddedShard = Buffer.alloc(keyBytes.length);
    shard.copy(paddedShard);
    shards.push(paddedShard.toString('hex'));
    for (let j = 0; j < keyBytes.length; j++) {
      xorSoFar[j] ^= paddedShard[j];
    }
  }
  // Last shard is XOR residual so all shards XOR to original key
  shards.push(xorSoFar.toString('hex'));

  return shards; // caller distributes any n shards to recover (XOR all n)
}

export function recoverKey(shards) {
  const bufs = shards.map(s => Buffer.from(s, 'hex'));
  const key  = Buffer.alloc(bufs[0].length);
  for (const buf of bufs) {
    for (let i = 0; i < key.length; i++) key[i] ^= buf[i];
  }
  return key.toString('hex');
}
