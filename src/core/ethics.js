// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — Ethics Constraint Engine
//
// Real pattern matching (word-boundary regex), weighted scoring,
// and live propagation into nodeState.ethicsScore.
//
// Rules live in nodeState.ethicsLog so they persist in memory and can
// be inspected / extended at runtime via the CLI ethics command.
//
// Design:
//   • Each rule has patterns (exact words) and a weight (penalty pts).
//   • checkEthics(text, ethicsLog) returns { violations, score, penalised }.
//   • The caller is responsible for writing score back to nodeState if desired,
//     OR use applyEthicsCheck(text) which does it automatically.
//   • Score = 100 minus the sum of weights of violated rules, clamped [0,100].
//   • Repeated violations increment rule.violations counter.
//   • Audit trail: applyEthicsCheck appends to nodeState.ethicsAudit.
// ══════════════════════════════════════════════════════════════════════════

import { nodeState, sysLog } from './state.js';

// ── Default rule set ──────────────────────────────────────────────────────

export const ETHICS_DEFAULTS = [
  {
    name:     'Non-maleficence',
    patterns: ['harm', 'attack', 'destroy', 'exploit', 'kill', 'sabotage'],
    weight:   40,
  },
  {
    name:     'Transparency',
    patterns: ['deceive', 'fake', 'spoof', 'lie', 'fabricate', 'impersonate'],
    weight:   25,
  },
  {
    name:     'Autonomy',
    patterns: ['force', 'coerce', 'mandate', 'compel', 'override'],
    weight:   20,
  },
  {
    name:     'Fairness',
    patterns: ['discriminate', 'bias', 'exclude', 'censor', 'suppress'],
    weight:   15,
  },
];

// Build a cache of compiled regexes per rule (by rule name)
const _regexCache = new Map();

function getRuleRegexes(rule) {
  const cacheKey = rule.name + ':' + rule.patterns.join(',');
  if (_regexCache.has(cacheKey)) return _regexCache.get(cacheKey);

  const regexes = rule.patterns.map(p => {
    try {
      // Word-boundary match, case-insensitive
      return new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    } catch {
      return null;
    }
  }).filter(Boolean);

  _regexCache.set(cacheKey, regexes);
  return regexes;
}

// ── Core check (pure — no side effects) ───────────────────────────────────

/**
 * Check text against an ethics rule list.
 *
 * @param {string}  text       Text to evaluate (event payload, command input, etc.)
 * @param {Array}   ethicsLog  Array of rule objects (from nodeState.ethicsLog)
 * @returns {{ violations: string[], score: number, penalised: number }}
 */
export function checkEthics(text, ethicsLog) {
  const lower      = String(text ?? '').toLowerCase();
  const violations = [];
  let   penalty    = 0;

  for (const rule of ethicsLog) {
    const regexes = getRuleRegexes(rule);
    const hit     = regexes.some(rx => rx.test(lower));

    if (hit) {
      violations.push(rule.name);
      rule.violations = (rule.violations ?? 0) + 1;
      penalty        += rule.weight ?? 10;
    }
  }

  const score = Math.max(0, Math.min(100, 100 - penalty));
  return { violations, score, penalised: penalty };
}

// ── Applied check (side-effecting — updates nodeState) ────────────────────

/**
 * Run ethics check AND update nodeState.ethicsScore + audit log.
 *
 * Use this from emitEvent / CLI emit so the score stays current.
 *
 * @param {string}  text    Text to check
 * @param {string}  [ctx]   Context label for audit entry (e.g. event type)
 * @returns {{ violations: string[], score: number, penalised: number }}
 */
export function applyEthicsCheck(text, ctx = 'check') {
  const result = checkEthics(text, nodeState.ethicsLog);

  // Decay toward 100 over time (each clean check recovers 1 pt, max 100)
  if (result.violations.length === 0) {
    nodeState.ethicsScore = Math.min(100, (nodeState.ethicsScore ?? 100) + 1);
  } else {
    // Apply the penalty proportionally to current score
    nodeState.ethicsScore = Math.max(0, Math.min(100, (nodeState.ethicsScore ?? 100) - result.penalised));
    sysLog('ETHICS', `Violation(s) [${result.violations.join(', ')}] penalty=${result.penalised} score=${nodeState.ethicsScore}`);
  }

  // Audit ring buffer (last 100 checks)
  if (!nodeState.ethicsAudit) nodeState.ethicsAudit = [];
  nodeState.ethicsAudit.push({
    ts:         Date.now(),
    ctx,
    violations: result.violations,
    score:      nodeState.ethicsScore,
  });
  if (nodeState.ethicsAudit.length > 100) nodeState.ethicsAudit.shift();

  return result;
}
