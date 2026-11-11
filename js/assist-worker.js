// Autocomplete worker: a separate Pyodide instance running Jedi (py/assist.py),
// so completions never interfere with (or get killed by) test runs.
// Messages: {id, type, ...} -> {id, ok, result | error}

let assist = null;

async function init({ pyodideUrl, assistUrl }) {
  importScripts(pyodideUrl + 'pyodide.js');
  const pyodide = await self.loadPyodide({ indexURL: pyodideUrl });
  try { await pyodide.loadPackage('numpy', { messageCallback: () => {} }); } catch { /* builtins-only completions */ }
  await pyodide.loadPackage('jedi', { messageCallback: () => {} });
  const src = await (await fetch(assistUrl, { cache: 'no-cache' })).text();
  pyodide.FS.writeFile('/home/pyodide/assist.py', src);
  pyodide.runPython('import sys; sys.path.insert(0, "/home/pyodide")');
  assist = pyodide.pyimport('assist');
  // Warm up Jedi (first inference is the slowest).
  assist.complete('import numpy as np\nnp.ze', 2, 5);
  return true;
}

const handlers = {
  init,
  complete: ({ code, line, col }) => JSON.parse(assist.complete(code, line, col)),
  describe: ({ index }) => JSON.parse(assist.describe(index)),
  signatures: ({ code, line, col }) => JSON.parse(assist.signatures(code, line, col)),
};

self.onmessage = async (ev) => {
  const { id, type, ...payload } = ev.data;
  try {
    self.postMessage({ id, ok: true, result: await handlers[type](payload) });
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e && e.message ? e.message : e) });
  }
};
