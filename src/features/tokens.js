// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — SVGT Token Ledger
// Mint, transfer, stake, payment channels — all event-sourced
// ══════════════════════════════════════════════════════════════════════════

import { nodeState, sysLog, computeGini } from '../core/state.js';
import { emitEvent } from './events.js';
import { randomHex } from '../core/crypto.js';

const STAKE_APY = 0.042; // 4.2%

/**
 * Mint tokens to a DID
 */
export async function mintTokens(toDID, amount) {
  if (amount <= 0) throw new Error('Amount must be positive');
  const event = await emitEvent('MINT', { to: toDID, amount });
  sysLog('TOKEN', `Minted ${amount} SVGT → ${toDID.slice(0, 20)}`);
  return event;
}

/**
 * Transfer tokens between DIDs
 */
export async function transferTokens(fromDID, toDID, amount) {
  const balance = nodeState.state.tokens[fromDID] || 0;
  if (balance < amount) throw new Error(`Insufficient balance: ${balance} < ${amount}`);
  const event = await emitEvent('TRANSFER', { from: fromDID, to: toDID, amount });
  sysLog('TOKEN', `Transfer ${amount} SVGT ${fromDID.slice(0, 16)} → ${toDID.slice(0, 16)}`);
  return event;
}

/**
 * Stake tokens
 */
export async function stakeTokens(did, amount) {
  const balance = nodeState.state.tokens[did] || 0;
  if (balance < amount) throw new Error(`Insufficient balance: ${balance} < ${amount}`);
  const event = await emitEvent('stake', { who: did, amount });
  sysLog('TOKEN', `Staked ${amount} SVGT by ${did.slice(0, 20)}`);
  return event;
}

/**
 * Unstake tokens
 */
export async function unstakeTokens(did, amount) {
  const staked = nodeState.state.stakes[did] || 0;
  if (staked < amount) throw new Error(`Insufficient stake: ${staked} < ${amount}`);
  const event = await emitEvent('unstake', { who: did, amount });
  sysLog('TOKEN', `Unstaked ${amount} SVGT by ${did.slice(0, 20)}`);
  return event;
}

/**
 * Claim staking yield (4.2% APY)
 */
export async function claimYield(did) {
  const staked = nodeState.state.stakes[did] || 0;
  if (!staked) throw new Error('No stake to claim yield on');
  const yield_ = Math.floor(staked * STAKE_APY * 100) / 100;
  const event  = await emitEvent('MINT', { to: did, amount: yield_, reason: 'stake_yield' });
  sysLog('TOKEN', `Yield claimed: ${yield_} SVGT by ${did.slice(0, 20)}`);
  return event;
}

/**
 * Open a payment channel
 */
export async function openChannel(peerDID, deposit) {
  const myDID  = nodeState.identity?.did;
  const balance = nodeState.state.tokens[myDID] || 0;
  if (balance < deposit) throw new Error(`Insufficient balance: ${balance} < ${deposit}`);
  const channelId = randomHex(8);
  const event = await emitEvent('channel_open', { channelId, peer: peerDID, deposit });
  sysLog('TOKEN', `Channel opened: ${channelId} with ${peerDID.slice(0, 16)} deposit=${deposit}`);
  return event;
}

/**
 * Token distribution summary
 */
export function tokenSummary() {
  const tokens = nodeState.state.tokens;
  const stakes = nodeState.state.stakes;
  const total  = Object.values(tokens).reduce((s, v) => s + v, 0);
  const staked = Object.values(stakes).reduce((s, v) => s + v, 0);
  const gini   = computeGini(tokens);
  const holders = Object.keys(tokens).length;

  return {
    totalSupply: total,
    totalStaked: staked,
    circulating: total - staked,
    holders,
    gini: gini.toFixed(4),
    balances: Object.entries(tokens)
      .sort(([, a], [, b]) => b - a)
      .map(([did, bal]) => ({ did: did.slice(0, 24) + '…', balance: bal, stake: stakes[did] || 0 })),
    channels: Object.entries(nodeState.state.channels || {})
      .map(([id, ch]) => ({ id, peer: ch.peer?.slice(0, 16), balance: ch.balance, deposit: ch.deposit })),
  };
}
