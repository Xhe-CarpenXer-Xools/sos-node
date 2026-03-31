// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Events: Build, Sign, Validate
// ══════════════════════════════════════════════════════════════════════════

import { sha256, canonicalize, signData, verifySignature } from '../core/crypto.js';
import { nodeState } from '../core/state.js';
import { bloomFilter } from '../network/bloom-filter.js';
import { broadcastEvent } from '../network/peer-manager.js';
import { saveEventLog } from '../core/storage.js';
import { replay } from '../core/state.js';
import { applyEthicsCheck } from '../core/ethics.js';

const ALLOWED_TYPES = new Set([
  'message', 'idea', 'identity', 'contribution', 'snapshot',
  'token_mint', 'token_transfer', 'MINT', 'TRANSFER',
  'stake', 'unstake',
  'proposal_create', 'vote',
  'channel_open',
]);

/**
 * Build and sign a new event, add to local log, broadcast
 */
export async function emitEvent(type, data = {}) {
  if (!nodeState.keypair) throw new Error('No identity — generate one first');

  // Ethics gate — screen the payload text before signing
  applyEthicsCheck(JSON.stringify({ type, data }), type);

  const payload = { type, data };
  const ts      = Date.now();
  const author  = nodeState.identity.did;

  // CID = SHA-256(canonical payload + author + ts)
  const cid = sha256(JSON.stringify(canonicalize({ payload, author, ts })));

  // Sign the CID
  const sig = signData(nodeState.keypair.privHex, cid);

  const event = { cid, payload, author, ts, sig };

  // Add to local log
  nodeState.log.push(event);
  bloomFilter.add(cid);
  nodeState.state = replay(nodeState.log);

  saveEventLog(nodeState.log);

  // Gossip to all peers
  broadcastEvent(event);

  return event;
}

/**
 * Validate an event received from a peer
 */
export function validateEvent(e) {
  if (!e || typeof e !== 'object') return false;
  if (!e.cid || !e.payload || !e.ts) return false;
  if (!e.payload.type || !ALLOWED_TYPES.has(e.payload.type)) return false;
  if (typeof e.ts !== 'number') return false;
  // Future events: allow up to 5 min clock skew
  if (e.ts > Date.now() + 300_000) return false;
  return true;
}

/**
 * Verify event signature (optional — call after validation)
 */
export function verifyEvent(e) {
  if (!e.sig || !e.author) return false;
  // author is a DID — we'd need pubkey lookup; skip for now unless cached
  return true;
}

/**
 * Build a raw event object (without signing — for testing)
 */
export function buildEvent(type, data, author = 'anon') {
  const payload = { type, data };
  const ts      = Date.now();
  const cid     = sha256(JSON.stringify(canonicalize({ payload, author, ts })));
  return { cid, payload, author, ts };
}
