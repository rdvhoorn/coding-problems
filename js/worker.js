// Pyodide worker. Messages: {id, type, ...} -> {id, ok, result | error}
//   init  {pyodideUrl, harnessUrl}   load Pyodide + numpy + py/harness.py
//   load  {code, problem}            compile the user's code for one problem
//   test  {args, expected}           run solution(*args) and compare
// The main thread enforces timeouts by terminating this worker.

let pyodide = null;
let harness = null;
let session = null;
let numpyError = null;

async function init({ pyodideUrl, harnessUrl }) {
  importScripts(pyodideUrl + 'pyodide.js');
  pyodide = await self.loadPyodide({ indexURL: pyodideUrl });
  try {
    await pyodide.loadPackage('numpy', { messageCallback: () => {} });
    pyodide.runPython('import numpy');
  } catch (e) {
    numpyError = String(e);
  }
  const src = await (await fetch(harnessUrl, { cache: 'no-cache' })).text();
  pyodide.FS.writeFile('/home/pyodide/harness.py', src);
  pyodide.runPython('import sys; sys.path.insert(0, "/home/pyodide")');
  harness = pyodide.pyimport('harness');
  return { python: pyodide.runPython('import sys; sys.version.split()[0]'), numpyError };
}

function load({ code, problem }) {
  if (session) session.destroy();
  session = harness.new_session_json(code, JSON.stringify(problem));
  return JSON.parse(session.load_json());
}

function test({ args, expected }) {
  return JSON.parse(session.run_json(JSON.stringify(args), JSON.stringify(expected)));
}

const handlers = { init, load, test };

self.onmessage = async (ev) => {
  const { id, type, ...payload } = ev.data;
  try {
    const result = await handlers[type](payload);
    self.postMessage({ id, ok: true, result });
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e && e.message ? e.message : e) });
  }
};
