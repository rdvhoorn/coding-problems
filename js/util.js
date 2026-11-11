// Shared helpers: dates (Europe/Amsterdam), formatting, storage, markdown+math.

export const CDN = {
  pyodide: 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/',
  monaco: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min',
};

export const TIMEZONE = 'Europe/Amsterdam';
export const CHALLENGE_DAYS = ['Mon', 'Tue', 'Wed', 'Thu'];

/** Today's date in Amsterdam as {date: 'YYYY-MM-DD', weekday: 'Mon'}. */
export function amsterdamToday(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday };
}

/** 'YYYY-MM-DD' -> 'Mon 16 Nov 2026' (date-only, no timezone shifts). */
export function prettyDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------- formatting

function isFloatTag(v) {
  return v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && '$float' in v;
}

function pyScalar(v) {
  if (v === null) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
  if (isFloatTag(v)) return v.$float;
  return null;
}

/** Format a JSON value as a Python literal. 2-D lists are printed one row per line. */
export function pyRepr(v, indent = 0) {
  const s = pyScalar(v);
  if (s !== null) return s;
  if (Array.isArray(v)) {
    const parts = v.map((x) => pyRepr(x, indent + 1));
    const nested = v.length > 1 && v.every(Array.isArray);
    if (nested) return '[' + parts.join(',\n' + ' '.repeat(indent + 1)) + ']';
    return '[' + parts.join(', ') + ']';
  }
  const entries = Object.entries(v).map(([k, x]) => `${pyScalar(k)}: ${pyRepr(x, indent + 1)}`);
  return '{' + entries.join(', ') + '}';
}

/** Parameter names from 'def solution(a: list[int], b: int | None = 3) -> X:' */
export function paramNames(signature) {
  const start = signature.indexOf('(');
  let depth = 0;
  let end = -1;
  for (let i = start; i < signature.length; i++) {
    if ('([{'.includes(signature[i])) depth++;
    else if (')]}'.includes(signature[i])) {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  const inner = signature.slice(start + 1, end);
  const names = [];
  let cur = '';
  depth = 0;
  for (const ch of inner + ',') {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      const name = cur.split(/[:=]/)[0].trim();
      if (name && name !== '/' && name !== '*') names.push(name);
      cur = '';
    } else cur += ch;
  }
  return names;
}

/** Render call arguments as 'name = value' lines. */
export function formatArgs(args, names) {
  return args.map((a, i) => {
    const name = names[i] ?? `arg${i}`;
    const val = pyRepr(a, name.length + 3);
    return `${name} = ${val}`;
  }).join('\n');
}

export function stubFor(problem) {
  return `import numpy as np\n\n\n${problem.signature}\n    pass\n`;
}

// ---------------------------------------------------------------- storage

const PREFIX = 'dcc:';

export const store = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
  remove(key) {
    try { localStorage.removeItem(PREFIX + key); } catch { /* storage unavailable */ }
  },
};

// ---------------------------------------------------------------- markdown + math

/** Markdown with $inline$ and $$display$$ math (KaTeX). Math is cut out before markdown runs. */
export function renderMarkdown(src) {
  const math = [];
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '`') {
      // copy code spans / fences verbatim
      const ticks = src.slice(i).match(/^`+/)[0];
      const close = src.indexOf(ticks, i + ticks.length);
      const end = close === -1 ? src.length : close + ticks.length;
      out += src.slice(i, end);
      i = end;
    } else if (ch === '\\' && src[i + 1] === '$') {
      out += '\\$';
      i += 2;
    } else if (ch === '$') {
      const display = src[i + 1] === '$';
      const delim = display ? '$$' : '$';
      const close = src.indexOf(delim, i + delim.length);
      if (close === -1) { out += ch; i++; continue; }
      math.push({ tex: src.slice(i + delim.length, close), display });
      out += `MATHPLACEHOLDER${math.length - 1}X`;
      i = close + delim.length;
    } else {
      out += ch;
      i++;
    }
  }
  let html = window.marked ? window.marked.parse(out) : `<pre>${escapeHtml(out)}</pre>`;
  html = html.replace(/MATHPLACEHOLDER(\d+)X/g, (_, n) => {
    const { tex, display } = math[Number(n)];
    if (!window.katex) return escapeHtml(display ? `$$${tex}$$` : `$${tex}$`);
    return window.katex.renderToString(tex, { displayMode: display, throwOnError: false });
  });
  return html;
}
