// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — JSONFlow VM
//
// Executes JSONFlow IR workflows in an isolated worker_threads sandbox
// with real gas metering, timeout enforcement, and per-step receipts.
//
// Worker file: src/features/workers/vm-worker.cjs  (CommonJS)
// The .cjs extension lets the worker use require() without ESM flags,
// while the rest of the project stays ESM.
//
// Result shape: { ok, gasUsed, elapsed, out, receipts, error? }
//   ok       — true if completed without error or gas exhaustion
//   gasUsed  — total gas consumed
//   elapsed  — wall-clock ms
//   out      — newline-joined output from emit/log steps
//   receipts — per-step [ { stepId, type, gasUsed, result } ]
//   error    — error message (only when ok=false)
// ══════════════════════════════════════════════════════════════════════════

import { Worker }         from 'worker_threads';
import { fileURLToPath }  from 'url';
import { dirname, join }  from 'path';
import { CONFIG }         from '../core/config.js';
import { nodeState, sysLog } from '../core/state.js';

const __dirname    = dirname(fileURLToPath(import.meta.url));
const WORKER_PATH  = join(__dirname, 'workers', 'vm-worker.cjs');

let _worker  = null;
let _running = false;

// ── Public API ────────────────────────────────────────────────────────────

export function vmIsRunning() { return _running; }

/**
 * Kill a running worker immediately.
 * Returns true if something was killed, false if idle.
 */
export function vmKill() {
  if (!_worker) return false;
  _worker.terminate();
  _worker  = null;
  _running = false;
  sysLog('VM', 'Worker terminated by user');
  return true;
}

/**
 * Execute a JSONFlow IR workflow in a sandboxed worker thread.
 *
 * @param {object} ir  { workflow, steps, gasLimit? }
 * @returns {Promise<{ ok, gasUsed, elapsed, out, receipts, error? }>}
 */
export async function vmExecute(ir) {
  if (_running) throw new Error('VM already running — use vm-kill first');

  const gasLimit = ir.gasLimit ?? CONFIG.vmGasLimit;
  const timeout  = CONFIG.vmTimeout;

  return new Promise(resolve => {
    _running = true;
    const started = Date.now();

    _worker = new Worker(WORKER_PATH, {
      workerData: { ir, gasLimit },
    });

    // Timeout watchdog
    const watchdog = setTimeout(() => {
      _worker?.terminate();
      _worker  = null;
      _running = false;
      const elapsed = Date.now() - started;
      sysLog('VM', `Workflow "${ir.workflow}" timed out after ${elapsed}ms`);
      resolve({
        ok: false, gasUsed: gasLimit, elapsed,
        out: '', receipts: [],
        error: `timeout after ${timeout}ms`,
      });
    }, timeout);

    _worker.on('message', result => {
      clearTimeout(watchdog);
      _worker  = null;
      _running = false;

      // Store per-step receipts in nodeState (ring buffer, last 200)
      for (const r of result.receipts ?? []) {
        nodeState.vmReceipts.push(r);
      }
      if (nodeState.vmReceipts.length > 200) {
        nodeState.vmReceipts.splice(0, nodeState.vmReceipts.length - 200);
      }

      nodeState.vmGasUsed += result.gasUsed ?? 0;

      sysLog('VM', [
        `Workflow "${ir.workflow}"`,
        `ok=${result.ok}`,
        `gas=${result.gasUsed}/${gasLimit}`,
        `elapsed=${result.elapsed}ms`,
      ].join(' '));

      resolve(result);
    });

    _worker.on('error', err => {
      clearTimeout(watchdog);
      _worker  = null;
      _running = false;
      const elapsed = Date.now() - started;
      sysLog('VM', `Worker error: ${err.message}`);
      resolve({ ok: false, gasUsed: 0, elapsed, out: '', receipts: [], error: err.message });
    });

    _worker.on('exit', code => {
      if (_running) {
        clearTimeout(watchdog);
        _worker  = null;
        _running = false;
        resolve({
          ok: false, gasUsed: 0, elapsed: Date.now() - started,
          out: '', receipts: [],
          error: `worker exited unexpectedly (code ${code})`,
        });
      }
    });
  });
}
