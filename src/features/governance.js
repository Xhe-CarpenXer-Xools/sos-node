// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Governance Engine
// Proposals, voting, timelock, delegation — all on-chain via event log
// ══════════════════════════════════════════════════════════════════════════

import { nodeState, sysLog } from '../core/state.js';
import { emitEvent } from './events.js';
import { sha256, canonicalize } from '../core/crypto.js';

const PROPOSAL_TYPES = ['Parameter', 'Upgrade', 'Treasury', 'Text'];

/**
 * Create a new governance proposal
 */
export async function createProposal({ title, type, description, timelock = 86400_000 }) {
  if (!PROPOSAL_TYPES.includes(type)) throw new Error(`Invalid proposal type: ${type}`);
  if (!title?.trim()) throw new Error('Proposal title required');

  const data = { title, type, description: description || '', timelock, execAfter: Date.now() + timelock };
  const event = await emitEvent('proposal_create', data);

  sysLog('GOV', `Proposal created: "${title}" [${type}] id=${event.cid.slice(0, 12)}`);
  return event;
}

/**
 * Cast a vote on a proposal
 */
export async function castVote(proposalId, choice, weight = 1) {
  if (!['yes', 'no', 'abs'].includes(choice)) throw new Error('Choice must be yes/no/abs');

  const proposals = nodeState.state.proposals;
  if (!proposals[proposalId]) throw new Error(`Proposal ${proposalId} not found`);
  const status = proposals[proposalId].status;
  if (status !== 'active' && status !== 'passed') throw new Error(`Proposal is ${status} — cannot vote`);

  const event = await emitEvent('vote', { proposalId, choice, weight });
  sysLog('GOV', `Vote cast: ${choice} on ${proposalId.slice(0, 12)} weight=${weight}`);
  return event;
}

/**
 * Delegate votes to another DID
 */
export async function delegateVotes(toDID, weight = 1) {
  const event = await emitEvent('vote_delegate', { to: toDID, weight });
  sysLog('GOV', `Votes delegated to ${toDID.slice(0, 20)} weight=${weight}`);
  return event;
}

/**
 * Execute a passed proposal (after timelock)
 */
export async function executeProposal(proposalId) {
  const proposals = nodeState.state.proposals;
  const proposal  = proposals[proposalId];
  if (!proposal) throw new Error(`Proposal ${proposalId} not found`);
  if (proposal.status !== 'passed') throw new Error('Proposal has not passed');
  if (Date.now() < proposal.execAfter) {
    const remaining = Math.ceil((proposal.execAfter - Date.now()) / 1000);
    throw new Error(`Timelock: ${remaining}s remaining`);
  }

  const event = await emitEvent('proposal_execute', { proposalId });
  sysLog('GOV', `Proposal executed: ${proposalId.slice(0, 12)}`);
  return event;
}

/**
 * List all proposals with vote tallies
 */
export function listProposals() {
  const proposals = nodeState.state.proposals;
  return Object.values(proposals).map(p => {
    const total   = (p.yes || 0) + (p.no || 0) + (p.abs || 0);
    const approval = total > 0 ? Math.round((p.yes / total) * 100) : 0;
    const timelockMs = p.execAfter ? Math.max(0, p.execAfter - Date.now()) : 0;
    return {
      id:        p.cid,
      title:     p.title,
      type:      p.type,
      status:    p.status,
      yes:       p.yes || 0,
      no:        p.no || 0,
      abs:       p.abs || 0,
      approval:  `${approval}%`,
      timelock:  timelockMs > 0 ? `${Math.ceil(timelockMs / 1000)}s` : 'elapsed',
      author:    p.author?.slice(0, 24) || 'anon',
      ts:        new Date(p.ts).toISOString(),
    };
  });
}
