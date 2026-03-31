// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Hash-Chained Merkle Ledger
// ══════════════════════════════════════════════════════════════════════════

import { sha256, buildMerkleRoot, merkleProof, signData } from '../core/crypto.js';
import { nodeState, sysLog } from '../core/state.js';
import { saveBlocks } from '../core/storage.js';
import { emitEvent } from './events.js';

const TX_TYPES = ['TRANSFER', 'MINT', 'STAKE', 'NOTE'];

/**
 * Submit a pending transaction
 */
export function submitTx(type, data) {
  if (!TX_TYPES.includes(type)) throw new Error(`Unknown tx type: ${type}`);
  const tx = { type, data, ts: Date.now(), id: sha256(JSON.stringify({ type, data, ts: Date.now() })) };
  nodeState.pendingTxs.push(tx);
  sysLog('LEDGER', `Tx queued: ${type} id=${tx.id.slice(0, 12)}`);
  return tx;
}

/**
 * Seal pending transactions into a new block
 */
export async function sealBlock() {
  if (!nodeState.pendingTxs.length) throw new Error('No pending transactions');

  const txs     = [...nodeState.pendingTxs];
  const prevBlock = nodeState.ledgerBlocks[nodeState.ledgerBlocks.length - 1] || null;
  const prevHash  = prevBlock ? prevBlock.hash : '0'.repeat(64);
  const merkleRoot = buildMerkleRoot(txs.map(tx => tx.id));

  const blockData = {
    index:      nodeState.ledgerBlocks.length,
    prevHash,
    merkleRoot,
    txCount:    txs.length,
    ts:         Date.now(),
    txs,
  };

  const hash = sha256(JSON.stringify(blockData));
  let sig    = null;
  if (nodeState.keypair) {
    sig = signData(nodeState.keypair.privHex, hash);
  }

  const block = { ...blockData, hash, sig };

  nodeState.ledgerBlocks.push(block);
  nodeState.pendingTxs = [];
  saveBlocks(nodeState.ledgerBlocks);

  // Emit as event so peers sync it
  await emitEvent('snapshot', { blockIndex: block.index, merkleRoot, hash });

  sysLog('LEDGER', `Block #${block.index} sealed: ${txs.length} txs merkle=${merkleRoot.slice(0, 12)}`);
  return block;
}

/**
 * Verify Merkle proof for a tx in a block
 */
export function verifyMerkleProof(blockIndex, txIndex) {
  const block = nodeState.ledgerBlocks[blockIndex];
  if (!block) return null;

  const txIds = block.txs.map(tx => tx.id);
  const result = merkleProof(txIds, txIndex);
  const isValid = result?.root === block.merkleRoot;

  return { isValid, proof: result?.proof, blockRoot: block.merkleRoot };
}

/**
 * Get block chain summary
 */
export function chainSummary() {
  const blocks = nodeState.ledgerBlocks;
  if (!blocks.length) return { height: 0, tip: null, totalTxs: 0 };
  const tip   = blocks[blocks.length - 1];
  const total = blocks.reduce((s, b) => s + b.txCount, 0);
  return { height: blocks.length, tip: tip.hash.slice(0, 12), totalTxs: total };
}
