// Code editor: Monaco from the CDN, with a plain <textarea> fallback.
// Interface: {getValue(), setValue(s), onChange(fn), focus(), addCommand(keys, fn)}

import { CDN } from './util.js';

const MONACO_TIMEOUT_MS = 15000;
let monacoPromise = null;

function loadMonaco() {
  if (monacoPromise) return monacoPromise;
  monacoPromise = new Promise((resolve, reject) => {
    const req = window.require;
    if (!req || !req.config) { reject(new Error('Monaco loader not available')); return; }
    // Workers can't be loaded cross-origin directly; bootstrap them from a data: URL.
    window.MonacoEnvironment = {
      getWorkerUrl: () => `data:text/javascript;charset=utf-8,${encodeURIComponent(
        `self.MonacoEnvironment = { baseUrl: '${CDN.monaco}/' };
         importScripts('${CDN.monaco}/vs/base/worker/workerMain.js');`,
      )}`,
    };
    req.config({ paths: { vs: `${CDN.monaco}/vs` } });
    const timer = setTimeout(() => reject(new Error('Monaco load timed out')), MONACO_TIMEOUT_MS);
    req(['vs/editor/editor.main'], () => { clearTimeout(timer); resolve(window.monaco); }, (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  return monacoPromise;
}

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function monacoEditor(monaco, container, value) {
  const editor = monaco.editor.create(container, {
    value,
    language: 'python',
    theme: darkQuery.matches ? 'vs-dark' : 'vs',
    automaticLayout: true,
    fontSize: 14,
    tabSize: 4,
    insertSpaces: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    // "By hand": no autocomplete popups.
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: 'off',
    parameterHints: { enabled: false },
    renderWhitespace: 'boundary',
    padding: { top: 8 },
  });
  darkQuery.addEventListener?.('change', (e) => monaco.editor.setTheme(e.matches ? 'vs-dark' : 'vs'));
  const keys = {
    'Mod-Enter': monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter,
    'Mod-Shift-Enter': monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter,
    'Mod-s': monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
  };
  return {
    kind: 'monaco',
    getValue: () => editor.getValue(),
    setValue: (s) => editor.setValue(s),
    onChange: (fn) => editor.onDidChangeModelContent(() => fn()),
    focus: () => editor.focus(),
    addCommand: (k, fn) => editor.addCommand(keys[k], fn),
    dispose: () => editor.dispose(),
  };
}

function textareaEditor(container, value) {
  const ta = document.createElement('textarea');
  ta.className = 'fallback-editor';
  ta.spellcheck = false;
  ta.value = value;
  container.appendChild(ta);
  const commands = [];
  ta.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    for (const { k, fn } of commands) {
      if (k === 'Mod-Enter' && mod && !e.shiftKey && e.key === 'Enter') { e.preventDefault(); fn(); return; }
      if (k === 'Mod-Shift-Enter' && mod && e.shiftKey && e.key === 'Enter') { e.preventDefault(); fn(); return; }
      if (k === 'Mod-s' && mod && e.key === 's') { e.preventDefault(); fn(); return; }
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: end } = ta;
      ta.setRangeText('    ', s, end, 'end');
      ta.dispatchEvent(new Event('input'));
    }
  });
  return {
    kind: 'textarea',
    getValue: () => ta.value,
    setValue: (s) => { ta.value = s; ta.dispatchEvent(new Event('input')); },
    onChange: (fn) => ta.addEventListener('input', fn),
    focus: () => ta.focus(),
    addCommand: (k, fn) => commands.push({ k, fn }),
    dispose: () => ta.remove(),
  };
}

export async function createEditor(container, value) {
  try {
    const monaco = await loadMonaco();
    container.textContent = '';
    return monacoEditor(monaco, container, value);
  } catch (e) {
    console.warn('Falling back to plain textarea editor:', e);
    container.textContent = '';
    return textareaEditor(container, value);
  }
}
