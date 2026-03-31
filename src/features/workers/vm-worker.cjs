// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — JSONFlow VM Worker (CommonJS)
//
// Runs inside worker_threads. CommonJS (.cjs) so require() works without
// --experimental-vm-modules.
//
// Receives:  workerData = { ir, gasLimit }
// Posts back: { ok, gasUsed, elapsed, out, receipts, error? }
//
// Supported step types:
//   compute  hash/transform a value
//   store    write to in-worker kv store
//   load     read from kv store
//   verify   assert a condition (soft fail by default)
//   emit     push string to output log
//   log      alias for emit
//   assert   hard-fail if condition is false
//   branch   conditional jump to another step id
//   loop     repeat sub-step list N times (hard cap 100)
//   return   stop execution, emit final value
//   noop     no-op
//
// Gas defaults (overridable per step via step.gas):
//   compute 500  store 300  load 100  verify 200  emit/log 200
//   assert 100  branch 50  loop 200  return 50  noop 10
// ══════════════════════════════════════════════════════════════════════════

'use strict';

const { workerData, parentPort } = require('worker_threads');
const crypto = require('crypto');

const { ir, gasLimit } = workerData;

// ── Gas schedule ──────────────────────────────────────────────────────────

const GAS_DEFAULTS = {
  compute: 500, store: 300, load: 100, verify: 200,
  emit: 200, log: 200, assert: 100, branch: 50,
  loop: 200, return: 50, noop: 10,
};

// ── Execution context ─────────────────────────────────────────────────────

const kv       = new Map();
const output   = [];
const receipts = [];
let   gasUsed  = 0;
const started  = Date.now();

// ── Helpers ───────────────────────────────────────────────────────────────

function charge(step) {
  const cost = (typeof step.gas === 'number') ? step.gas : (GAS_DEFAULTS[step.type] || 10);
  gasUsed += cost;
  return cost;
}

function resolveValue(v) {
  if (typeof v !== 'string') return v;
  return v.replace(/\{(\w+)\}/g, (_, k) => {
    const val = kv.get(k);
    return val !== undefined ? String(val) : `{${k}}`;
  });
}

function evalCondition(cond) {
  if (typeof cond === 'boolean') return cond;
  if (cond === 'true'  || cond === 1)  return true;
  if (cond === 'false' || cond === 0)  return false;
  if (typeof cond === 'string') {
    const m = cond.match(/^\{(\w+)\}\s*(==|!=|>|<|>=|<=)\s*(.+)$/);
    if (m) {
      const [, key, op, right] = m;
      const lv = kv.get(key);
      const rv = isNaN(right) ? right.trim() : Number(right);
      if (op === '==') return lv == rv;
      if (op === '!=') return lv != rv;
      if (op === '>')  return Number(lv) >  rv;
      if (op === '<')  return Number(lv) <  rv;
      if (op === '>=') return Number(lv) >= rv;
      if (op === '<=') return Number(lv) <= rv;
    }
    if (cond.startsWith('{') && cond.endsWith('}')) {
      return !!kv.get(cond.slice(1, -1));
    }
  }
  return !!cond;
}

function computeValue(input, algo) {
  const s = String(input ?? '');
  switch ((algo || 'hash').toLowerCase()) {
    case 'sha256': case 'hash':
      return crypto.createHash('sha256').update(s).digest('hex');
    case 'sha1':
      return crypto.createHash('sha1').update(s).digest('hex');
    case 'md5':
      return crypto.createHash('md5').update(s).digest('hex');
    case 'upper':   return s.toUpperCase();
    case 'lower':   return s.toLowerCase();
    case 'reverse': return s.split('').reverse().join('');
    case 'length':  return s.length;
    case 'add': {
      const nums = s.split(',').map(n => parseFloat(n.trim())).filter(n => !isNaN(n));
      return nums.reduce((a, b) => a + b, 0);
    }
    case 'count': return s.split(',').filter(Boolean).length;
    default:      return s;
  }
}

// ── Single step executor ──────────────────────────────────────────────────

function execStep(step) {
  const cost = charge(step);
  if (gasUsed > gasLimit) throw { code: 'GAS', msg: 'gas limit exceeded' };

  const p      = step.params || {};
  let   result = null;
  let   err    = null;

  try {
    switch (step.type) {

      case 'compute': {
        const input = resolveValue(p.input ?? p.value ?? '');
        result = computeValue(input, p.algo);
        if (p.store) kv.set(p.store, result);
        break;
      }

      case 'store': {
        const val = resolveValue(p.value ?? p.data ?? '');
        kv.set(p.key || step.id, val);
        result = `stored:${p.key || step.id}`;
        break;
      }

      case 'load': {
        result = kv.get(p.key) ?? null;
        if (p.into) kv.set(p.into, result);
        break;
      }

      case 'verify': {
        const cond = 'condition' in p ? p.condition : ('expected' in p ? p.expected : true);
        const pass = evalCondition(cond);
        result = pass ? 'verified' : 'failed';
        if (!pass && p.hard !== false) {
          err = `verify failed: ${p.msg || String(cond)}`;
        }
        break;
      }

      case 'emit':
      case 'log': {
        const msg = resolveValue(p.msg ?? p.value ?? p.text ?? '');
        output.push(msg);
        result = msg;
        break;
      }

      case 'assert': {
        const pass = evalCondition(p.condition ?? p.cond ?? true);
        result = pass ? 'ok' : 'ASSERT_FAILED';
        if (!pass) err = `assertion failed: ${p.msg || p.message || String(p.condition ?? p.cond)}`;
        break;
      }

      case 'return': {
        const val = resolveValue(p.value ?? '');
        if (val) output.push(String(val));
        result = val;
        break;
      }

      case 'branch':
      case 'loop':
      case 'noop':
      default:
        result = 'noop';
        break;
    }
  } catch (e) {
    if (e && e.code === 'GAS') throw e;
    err    = e.message || String(e);
    result = 'error';
  }

  receipts.push({
    stepId:  step.id || step.type,
    type:    step.type,
    gasUsed: cost,
    result:  err ? `ERROR: ${err}` : String(result ?? 'ok'),
  });

  if (err) throw new Error(err);
  return result;
}

// ── Flow executor (handles branch + loop at the frame level) ───────────────

function execSteps(steps, depth) {
  if (depth > 10) throw new Error('max recursion depth exceeded');

  let i = 0;
  while (i < steps.length) {
    const step = steps[i];
    if (!step || !step.type) { i++; continue; }

    // ── loop ──────────────────────────────────────────────────────────────
    if (step.type === 'loop') {
      const p    = step.params || {};
      const n    = Math.min(p.times ?? p.count ?? 1, 100);
      const body = p.body || [];
      const cost = charge(step);
      if (gasUsed > gasLimit) throw { code: 'GAS', msg: 'gas limit exceeded' };
      receipts.push({ stepId: step.id || 'loop', type: 'loop', gasUsed: cost, result: `x${n}` });
      for (let k = 0; k < n; k++) {
        kv.set('_loopIndex', k);
        execSteps(body, depth + 1);
      }
      i++;
      continue;
    }

    // ── branch ────────────────────────────────────────────────────────────
    if (step.type === 'branch') {
      const p    = step.params || {};
      const pass = evalCondition(p.condition ?? p.cond ?? true);
      const dest = pass ? p.then : p.else;
      const cost = charge(step);
      if (gasUsed > gasLimit) throw { code: 'GAS', msg: 'gas limit exceeded' };
      receipts.push({
        stepId:  step.id || 'branch',
        type:    'branch',
        gasUsed: cost,
        result:  `→${dest || 'fall-through'}`,
      });
      if (dest) {
        const destIdx = steps.findIndex(s => s.id === dest);
        if (destIdx !== -1) { i = destIdx; continue; }
      }
      i++;
      continue;
    }

    // ── return ────────────────────────────────────────────────────────────
    if (step.type === 'return') {
      execStep(step);
      return;
    }

    execStep(step);
    i++;
  }
}

// ── Run ───────────────────────────────────────────────────────────────────

try {
  execSteps(ir.steps ?? [], 0);
  parentPort.postMessage({
    ok:       true,
    gasUsed,
    elapsed:  Date.now() - started,
    out:      output.join('\n'),
    receipts,
  });
} catch (e) {
  parentPort.postMessage({
    ok:       false,
    gasUsed,
    elapsed:  Date.now() - started,
    out:      output.join('\n'),
    receipts,
    error:    (e && e.code === 'GAS')
                ? `gas limit exceeded (used ${gasUsed}/${gasLimit})`
                : (e.message || String(e)),
  });
}
