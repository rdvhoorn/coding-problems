// Main-thread client for the autocomplete worker. Started lazily; every call
// resolves to null on failure or timeout so the editor never blocks on it.

import { CDN } from './util.js';

const CALL_TIMEOUT_MS = 4000;

class Assist {
  constructor() {
    this.worker = null;
    this.ready = null;
    this.nextId = 1;
    this.pending = new Map();
    this.queue = Promise.resolve();
    this.completionId = 0;
  }

  start() {
    if (this.ready) return this.ready;
    this.worker = new Worker(new URL('./assist-worker.js', import.meta.url));
    this.worker.onmessage = (ev) => {
      const { id, ok, result, error } = ev.data;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      ok ? p.resolve(result) : p.reject(new Error(error));
    };
    const assistUrl = new URL('../py/assist.py', import.meta.url).href;
    this.ready = this.raw('init', { pyodideUrl: CDN.pyodide, assistUrl }).then(() => true, (e) => {
      console.warn('Autocomplete unavailable:', e);
      return false;
    });
    return this.ready;
  }

  raw(type, payload) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, ...payload });
    });
  }

  /** Serialised call with timeout; resolves to null if not ready, failed or too slow. */
  call(type, payload) {
    if (!this.ready) return Promise.resolve(null);
    const run = async () => {
      if (!(await this.ready)) return null;
      return Promise.race([
        this.raw(type, payload).catch(() => null),
        new Promise((r) => setTimeout(() => r(null), CALL_TIMEOUT_MS)),
      ]);
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => null);
    return p;
  }

  /** -> {id, items: [{name, type}]} | null. line 1-based, col 0-based. */
  async complete(code, line, col) {
    const items = await this.call('complete', { code, line, col });
    if (!items) return null;
    return { id: ++this.completionId, items };
  }

  /** Details for item `index` of completion list `id` (only the latest list is kept). */
  async describe(id, index) {
    if (id !== this.completionId) return null;
    return this.call('describe', { index });
  }

  signatures(code, line, col) {
    return this.call('signatures', { code, line, col });
  }
}

export const assist = new Assist();
