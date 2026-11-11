// Runs tests in a Pyodide Web Worker with a per-test timeout.
// On timeout the worker is terminated (the only reliable way to stop a busy
// Python loop without SharedArrayBuffer, which GitHub Pages can't enable) and
// a fresh one is started for the remaining tests.

import { CDN } from './util.js';

export const TEST_TIMEOUT_MS = 2000;
const LOAD_TIMEOUT_MS = 5000;
const MAX_CONSECUTIVE_TIMEOUTS = 2;

class TimeoutError extends Error {}

export class Runner {
  constructor(onStatus = () => {}) {
    this.onStatus = onStatus;
    this.nextId = 1;
    this.pending = new Map();
    this.info = null;
    this.spawn();
  }

  spawn() {
    if (this.worker) this.worker.terminate();
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('worker restarted'));
    }
    this.pending.clear();
    this.worker = new Worker(new URL('./worker.js', import.meta.url));
    this.worker.onmessage = (ev) => {
      const { id, ok, result, error } = ev.data;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      clearTimeout(p.timer);
      ok ? p.resolve(result) : p.reject(new Error(error));
    };
    this.worker.onerror = (ev) => {
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(ev.message || 'worker error')); }
      this.pending.clear();
    };
    this.onStatus('loading');
    const harnessUrl = new URL('../py/harness.py', import.meta.url).href;
    this.ready = this.call('init', { pyodideUrl: CDN.pyodide, harnessUrl }).then(
      (info) => { this.info = info; this.onStatus('ready', info); return info; },
      (err) => { this.onStatus('error', err); throw err; },
    );
    this.ready.catch(() => {});
  }

  call(type, payload, timeoutMs = 0) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => {
        this.pending.delete(id);
        reject(new TimeoutError(`${type} timed out`));
      }, timeoutMs) : null;
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ id, type, ...payload });
    });
  }

  /** Start a fresh worker after a timeout and reload the user's code into it. */
  async restart(code, problem) {
    this.spawn();
    await this.ready;
    this.onStatus('busy');
    return this.call('load', { code, problem }, LOAD_TIMEOUT_MS);
  }

  /**
   * Run `tests` ([{args, expected}]) against `code`.
   * Calls onResult(i, result) as each test finishes; resolves to the result list.
   * Result: {status: pass|fail|error|timeout, actual?, message?, error?, stdout}
   */
  async run(code, problem, tests, onResult = () => {}) {
    await this.ready;
    this.onStatus('busy');
    const meta = { signature: problem.signature, array_args: problem.array_args, tolerance: problem.tolerance };
    const results = [];
    try {
      let load;
      try {
        load = await this.call('load', { code, problem: meta }, LOAD_TIMEOUT_MS);
      } catch (e) {
        if (!(e instanceof TimeoutError)) throw e;
        this.spawn();
        const r = { status: 'timeout', error: `Your code's top-level statements ran for more than ${LOAD_TIMEOUT_MS / 1000}s.`, stdout: '' };
        tests.forEach((_, i) => { results.push(r); onResult(i, r); });
        return results;
      }
      if (load.error) {
        const r = { status: 'error', error: load.error, stdout: load.stdout };
        tests.forEach((_, i) => { results.push(r); onResult(i, r); });
        return results;
      }
      let consecutiveTimeouts = 0;
      for (let i = 0; i < tests.length; i++) {
        let r;
        if (consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
          // Restarting Pyodide takes a few seconds; after repeated timeouts assume the rest loop too.
          r = { status: 'timeout', error: 'Not run: the previous tests timed out.', stdout: '' };
        } else {
          try {
            r = await this.call('test', { args: tests[i].args, expected: tests[i].expected }, TEST_TIMEOUT_MS);
            consecutiveTimeouts = 0;
          } catch (e) {
            if (!(e instanceof TimeoutError)) throw e;
            consecutiveTimeouts++;
            r = { status: 'timeout', error: `Exceeded the ${TEST_TIMEOUT_MS / 1000}s time limit (infinite loop?).`, stdout: '' };
            const more = i < tests.length - 1 && consecutiveTimeouts < MAX_CONSECUTIVE_TIMEOUTS;
            if (more) await this.restart(code, meta);
            else this.spawn();
          }
        }
        results.push(r);
        onResult(i, r);
      }
      return results;
    } finally {
      this.ready.then(() => this.onStatus('ready', this.info), () => {});
    }
  }
}
