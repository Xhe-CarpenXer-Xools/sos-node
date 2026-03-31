// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Node State
// ══════════════════════════════════════════════════════════════════════════

// Ethics rule defaults (inlined to avoid circular import with ethics.js)
const ETHICS_DEFAULTS = [
  { name: 'Non-maleficence', patterns: ['harm', 'attack', 'destroy', 'exploit', 'kill', 'sabotage'], weight: 40 },
  { name: 'Transparency',    patterns: ['deceive', 'fake', 'spoof', 'lie', 'fabricate', 'impersonate'], weight: 25 },
  { name: 'Autonomy',        patterns: ['force', 'coerce', 'mandate', 'compel', 'override'], weight: 20 },
  { name: 'Fairness',        patterns: ['discriminate', 'bias', 'exclude', 'censor', 'suppress'], weight: 15 },
];

export function createInitialState() {
  return {
    messages: [],
    ideas: {},
    identities: {},
    contributions: 0,
    tokens: {},
    proposals: {},
    votes: {},
    txCount: 0,
    stakes: {},
    channels: {},
    snapshots: [],
  };
}

// Global node state — no browser globals
export const nodeState = {
  // Identity
  identity: null,
  keypair: null,

  // Event log
  log: [],
  archiveLog: [],
  archiveMerkleRoots: [],

  // Derived replayed state
  state: createInitialState(),

  // Network — Map of peerId → PeerEntry
  peers: new Map(),
  knownAddrs: new Set(),   // "host:port" strings
  myPort: null,
  myAddress: null,
  server: null,            // net.Server

  // Ethics
  ethicsLog: ETHICS_DEFAULTS.map(e => ({ ...e, violations: 0 })),
  ethicsScore: 100,

  // Ledger
  ledgerBlocks: [],
  pendingTxs: [],

  // VM
  vmReceipts: [],
  vmGasUsed: 0,

  // Metrics
  gossipCount: 0,
  bloomDeduped: 0,
  startedAt: Date.now(),

  // System log ring buffer
  sysLog: [],
};

// ── State machine replay ─────────────────────────────────────────────────

export function replay(events) {
  const s = createInitialState();

  for (const e of events) {
    const { type, data } = e.payload;

    if (type === 'message') {
      s.messages.push({ ...data, author: e.author, ts: e.ts });
    }
    if (type === 'idea') {
      s.ideas[e.cid] = { ...data, author: e.author, ts: e.ts };
    }
    if (type === 'identity') {
      s.identities[e.author] = data;
    }
    if (type === 'contribution') {
      s.contributions += (data.amount || 1);
    }
    if (type === 'snapshot') {
      s.snapshots.push(e.cid);
    }
    if (type === 'token_mint' || type === 'MINT') {
      s.tokens[data.to] = (s.tokens[data.to] || 0) + data.amount;
      s.txCount++;
    }
    if (type === 'token_transfer' || type === 'TRANSFER') {
      if (data.from) s.tokens[data.from] = (s.tokens[data.from] || 0) - data.amount;
      s.tokens[data.to] = (s.tokens[data.to] || 0) + data.amount;
      s.txCount++;
    }
    if (type === 'stake') {
      s.stakes[data.who] = (s.stakes[data.who] || 0) + data.amount;
    }
    if (type === 'unstake') {
      s.stakes[data.who] = Math.max(0, (s.stakes[data.who] || 0) - data.amount);
    }
    if (type === 'proposal_create') {
      s.proposals[e.cid] = {
        ...data, cid: e.cid, author: e.author, ts: e.ts,
        status: 'active', yes: 0, no: 0, abs: 0,
      };
    }
    if (type === 'vote') {
      const p = s.proposals[data.proposalId];
      if (p) {
        p[data.choice] = (p[data.choice] || 0) + 1;
        const total = p.yes + p.no + p.abs;
        if (total > 0 && p.yes / total >= 0.51) p.status = 'passed';
      }
    }
    if (type === 'channel_open') {
      s.channels[data.channelId] = {
        peer: data.peer, deposit: data.deposit, balance: data.deposit, ts: e.ts,
      };
    }
  }

  return s;
}

// ── Gini coefficient ─────────────────────────────────────────────────────

export function computeGini(balances) {
  const vals = Object.values(balances).filter(v => v > 0);
  if (vals.length < 2) return 0;
  vals.sort((a, b) => a - b);
  let s = 0;
  for (let i = 0; i < vals.length; i++) {
    s += (2 * i - vals.length + 1) * vals[i];
  }
  return Math.max(0, s / (vals.length * vals.reduce((a, b) => a + b, 0)));
}

// ── System log ───────────────────────────────────────────────────────────

export function sysLog(layer, msg) {
  const entry = {
    layer,
    msg,
    ts: new Date().toISOString(),
  };
  nodeState.sysLog.push(entry);
  if (nodeState.sysLog.length > 500) nodeState.sysLog.shift();
  return entry;
}
