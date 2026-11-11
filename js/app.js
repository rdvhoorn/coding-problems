import {
  amsterdamToday, prettyDate, escapeHtml, pyRepr, paramNames, formatArgs, stubFor, store,
  renderMarkdown, CHALLENGE_DAYS,
} from './util.js';
import { Runner } from './runner.js';
import { createEditor } from './editor.js';

const TIMER_SECONDS = 15 * 60;
const view = document.getElementById('view');
const pyStatus = document.getElementById('py-status');

// ------------------------------------------------------------------ runtime

const runner = new Runner((state, info) => {
  pyStatus.dataset.state = state;
  if (state === 'loading') pyStatus.textContent = 'Python: loading…';
  else if (state === 'busy') pyStatus.textContent = 'Python: running…';
  else if (state === 'error') pyStatus.textContent = 'Python: failed to load';
  else if (state === 'ready') {
    pyStatus.textContent = `Python ${info?.python ?? ''} ready`;
    if (info?.numpyError) pyStatus.textContent += ' (numpy unavailable)';
  }
});

// ------------------------------------------------------------------ data

async function fetchJson(path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) {
    const err = new Error(`${path}: HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// ------------------------------------------------------------------ routing

let cleanup = () => {};
let routeToken = 0;

function setNav(name) {
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
}

async function route() {
  cleanup();
  cleanup = () => {};
  routeToken++;
  const hash = location.hash.replace(/^#/, '') || '/';
  const m = hash.match(/^\/p\/(\d{4}-\d{2}-\d{2})$/);
  window.scrollTo(0, 0);
  try {
    if (hash === '/' || hash === '') { setNav('today'); await showToday(); }
    else if (hash === '/archive') { setNav('archive'); await showArchive(); }
    else if (m) { setNav(m[1] === amsterdamToday().date ? 'today' : 'archive'); await showProblem(m[1]); }
    else { setNav(''); view.innerHTML = notice('Page not found', '<a href="#/">Go to today\'s challenge</a>'); }
  } catch (e) {
    console.error(e);
    view.innerHTML = notice('Something went wrong', `<pre>${escapeHtml(e.message)}</pre>`);
  }
}

function notice(title, body) {
  return `<section class="notice"><h1>${escapeHtml(title)}</h1>${body}</section>`;
}

// ------------------------------------------------------------------ today / archive

async function showToday() {
  const { date, weekday } = amsterdamToday();
  if (!CHALLENGE_DAYS.includes(weekday)) {
    view.innerHTML = notice('No challenge today',
      `<p>Challenges run Monday to Thursday. It's ${escapeHtml(prettyDate(date))} in Amsterdam.</p>
       <p><a class="btn" href="#/archive">Browse the archive</a></p>`);
    return;
  }
  await showProblem(date, { isToday: true });
}

function scoreBadge(date) {
  const score = store.get(`score:${date}`);
  if (score) {
    const full = score.passed === score.total;
    return `<span class="score ${full ? 'full' : 'partial'}">${full ? '✓ ' : ''}${score.passed}/${score.total}</span>`;
  }
  if (store.get(`code:${date}`)) return '<span class="score started">started</span>';
  return '<span class="score none">—</span>';
}

async function showArchive() {
  const today = amsterdamToday().date;
  const index = await fetchJson('problems/index.json');
  const past = index.filter((p) => p.date <= today).sort((a, b) => b.date.localeCompare(a.date));
  const upcoming = index.length - past.length;
  const rows = past.map((p) => `
    <tr>
      <td class="date">${escapeHtml(prettyDate(p.date))}${p.date === today ? ' <span class="tag today">today</span>' : ''}</td>
      <td><a href="#/p/${p.date}">${escapeHtml(p.title)}</a></td>
      <td><span class="difficulty ${escapeHtml(p.difficulty)}">${escapeHtml(p.difficulty)}</span></td>
      <td class="topic">${escapeHtml(p.topic ?? '')}</td>
      <td>${scoreBadge(p.date)}</td>
    </tr>`).join('');
  view.innerHTML = `
    <section class="archive">
      <h1>Archive</h1>
      ${past.length ? `
      <table>
        <thead><tr><th>Date</th><th>Problem</th><th>Difficulty</th><th>Topic</th><th>Best</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>` : '<p class="muted">No problems yet.</p>'}
      ${upcoming ? `<p class="muted">${upcoming} upcoming problem${upcoming === 1 ? '' : 's'} hidden until their day.</p>` : ''}
    </section>`;
}

// ------------------------------------------------------------------ problem view

async function showProblem(date, { isToday = false } = {}) {
  const token = routeToken;
  const today = amsterdamToday().date;
  if (date > today && !sessionStorageGet(`peek:${date}`)) {
    view.innerHTML = notice('Not yet',
      `<p>This problem is scheduled for ${escapeHtml(prettyDate(date))}.</p>
       <p><a class="btn" href="#/archive">Archive</a> <button class="btn secondary" id="peek">Open it anyway</button></p>`);
    document.getElementById('peek').onclick = () => { sessionStorageSet(`peek:${date}`, '1'); route(); };
    return;
  }

  let problem;
  try {
    problem = await fetchJson(`problems/${date}.json`);
    if (token !== routeToken) return;
  } catch (e) {
    if (e.status === 404) {
      view.innerHTML = notice(isToday ? 'No problem published for today yet' : 'Problem not found',
        `<p>There is no problem for ${escapeHtml(prettyDate(date))}.</p><p><a class="btn" href="#/archive">Browse the archive</a></p>`);
      return;
    }
    throw e;
  }

  const names = paramNames(problem.signature);
  const examples = problem.examples.map((ex) => `
    <div class="example">
      <pre class="code">${escapeHtml(formatArgs(ex.args, names))}</pre>
      <div class="arrow">→</div>
      <pre class="code">${escapeHtml(pyRepr(ex.expected))}</pre>
      ${ex.explanation ? `<p class="explanation">${escapeHtml(ex.explanation)}</p>` : ''}
    </div>`).join('');
  const publicTests = problem.public_tests.map((t, i) => `
    <li><pre class="code">${escapeHtml(formatArgs(t.args, names))}</pre>
        <pre class="code expected">→ ${escapeHtml(pyRepr(t.expected))}</pre></li>`).join('');

  view.innerHTML = `
    <section class="problem">
      <div class="pane statement">
        <div class="meta">
          <span>${escapeHtml(prettyDate(problem.date))}</span>
          <span class="difficulty ${escapeHtml(problem.difficulty)}">${escapeHtml(problem.difficulty)}</span>
          ${problem.topic ? `<span class="topic">${escapeHtml(problem.topic)}</span>` : ''}
        </div>
        <h1>${escapeHtml(problem.title)}</h1>
        <div class="markdown">${renderMarkdown(problem.description)}</div>
        <h2>Signature</h2>
        <pre class="code">${escapeHtml(problem.signature)}</pre>
        <p class="muted small">Standard library + NumPy. ${problem.array_args
          ? `Array arguments arrive as <code>np.ndarray</code> (${Object.entries(problem.array_args).map(([k, v]) => `<code>${escapeHtml(k)}</code>: ${escapeHtml(v)}`).join(', ')}); others as plain Python values.`
          : 'Arguments arrive as plain Python values.'}
          You may return lists or arrays.</p>
        <h2>Examples</h2>
        ${examples}
        <h2>Public tests</h2>
        <ol class="tests">${publicTests}</ol>
        <p class="muted">+ ${problem.hidden_tests.length} hidden tests run when you submit.</p>
      </div>
      <div class="pane workspace">
        <div class="toolbar">
          <div class="timer" id="timer" title="Soft 15-minute timer: starts when you type">
            <span class="timer-value">15:00</span>
            <button class="icon" id="timer-reset" title="Reset timer">↺</button>
          </div>
          <span class="save-state muted small" id="save-state"></span>
          <span class="spacer"></span>
          <button class="btn secondary" id="reset-code" title="Replace your code with the starting stub">Reset code</button>
          <button class="btn" id="run" title="Run public tests (Ctrl/Cmd+Enter)">Run</button>
          <button class="btn primary" id="submit" title="Run all tests (Ctrl/Cmd+Shift+Enter)">Submit</button>
        </div>
        <div class="editor" id="editor"><p class="muted pad">Loading editor…</p></div>
        <div class="results" id="results"></div>
      </div>
    </section>`;

  // ---- editor + autosave
  const codeKey = `code:${date}`;
  const editor = await createEditor(document.getElementById('editor'), store.get(codeKey) ?? stubFor(problem));
  if (token !== routeToken) { editor.dispose(); return; } // navigated away while loading

  const timer = new SoftTimer(date, document.getElementById('timer'));
  const saveState = document.getElementById('save-state');
  let programmatic = false;
  let saveTimer = null;
  const saveNow = () => {
    clearTimeout(saveTimer);
    store.set(codeKey, editor.getValue());
    saveState.textContent = 'saved';
  };
  editor.onChange(() => {
    if (programmatic) return;
    timer.start();
    saveState.textContent = 'editing…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  });

  document.getElementById('reset-code').onclick = () => {
    if (!confirm('Replace your code with the starting stub?')) return;
    programmatic = true;
    editor.setValue(stubFor(problem));
    programmatic = false;
    store.remove(codeKey);
    saveState.textContent = '';
  };

  // ---- run / submit
  const runBtn = document.getElementById('run');
  const submitBtn = document.getElementById('submit');
  const resultsEl = document.getElementById('results');
  let busy = false;

  async function execute(kind) {
    if (busy) return;
    busy = true;
    runBtn.disabled = submitBtn.disabled = true;
    saveNow();
    const code = editor.getValue();
    const tests = kind === 'run' ? problem.public_tests : [...problem.public_tests, ...problem.hidden_tests];
    const progress = (n) => {
      resultsEl.innerHTML = `<p class="muted">${runner.info ? `Running test ${Math.min(n + 1, tests.length)}/${tests.length}…` : 'Waiting for Python to load…'}</p>`;
    };
    progress(0);
    try {
      const results = await runner.run(code, problem, tests, (i) => progress(i + 1));
      if (kind === 'run') renderRun(resultsEl, problem, names, results);
      else renderSubmit(resultsEl, problem, names, results, date);
    } catch (e) {
      resultsEl.innerHTML = `<div class="result error"><strong>Could not run your code.</strong><pre>${escapeHtml(e.message)}</pre></div>`;
    } finally {
      busy = false;
      runBtn.disabled = submitBtn.disabled = false;
    }
  }
  runBtn.onclick = () => execute('run');
  submitBtn.onclick = () => execute('submit');
  editor.addCommand('Mod-Enter', () => execute('run'));
  editor.addCommand('Mod-Shift-Enter', () => execute('submit'));
  editor.addCommand('Mod-s', saveNow);

  cleanup = () => {
    clearTimeout(saveTimer);
    if (saveState.textContent === 'editing…') store.set(codeKey, editor.getValue());
    timer.stop();
    editor.dispose();
  };
  editor.focus();
}

function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } }

// ------------------------------------------------------------------ results rendering

const STATUS_LABEL = { pass: '✓ pass', fail: '✗ wrong answer', error: '⚠ error', timeout: '⏱ timeout' };

function caseHtml(label, test, result, names, { open = false } = {}) {
  const parts = [
    `<div class="kv"><span>Input</span><pre class="code">${escapeHtml(formatArgs(test.args, names))}</pre></div>`,
    `<div class="kv"><span>Expected</span><pre class="code">${escapeHtml(pyRepr(test.expected))}</pre></div>`,
  ];
  if ('actual' in result) parts.push(`<div class="kv"><span>Actual</span><pre class="code">${escapeHtml(pyRepr(result.actual))}</pre></div>`);
  if (result.message) parts.push(`<div class="kv"><span>Note</span><pre class="code">${escapeHtml(result.message)}</pre></div>`);
  if (result.error) parts.push(`<div class="kv"><span>Error</span><pre class="code err">${escapeHtml(result.error)}</pre></div>`);
  if (result.stdout) parts.push(`<div class="kv"><span>stdout</span><pre class="code">${escapeHtml(result.stdout)}</pre></div>`);
  return `
    <details class="case ${result.status}" ${open ? 'open' : ''}>
      <summary><span class="status">${STATUS_LABEL[result.status] ?? result.status}</span> ${escapeHtml(label)}</summary>
      <div class="case-body">${parts.join('')}</div>
    </details>`;
}

function count(results) {
  return results.filter((r) => r.status === 'pass').length;
}

function renderRun(el, problem, names, results) {
  const passed = count(results);
  const all = passed === results.length;
  el.innerHTML = `
    <div class="summary ${all ? 'good' : 'bad'}">Public tests: <strong>${passed}/${results.length}</strong> passed${all ? ' — try Submit!' : ''}</div>
    ${results.map((r, i) => caseHtml(`Public test ${i + 1}`, problem.public_tests[i], r, names, { open: true })).join('')}`;
}

function renderSubmit(el, problem, names, results, date) {
  const nPub = problem.public_tests.length;
  const pub = results.slice(0, nPub);
  const hid = results.slice(nPub);
  const passed = count(results);
  const total = results.length;
  const all = passed === total;

  const best = store.get(`score:${date}`);
  if (!best || passed > best.passed || best.total !== total) {
    store.set(`score:${date}`, { passed, total, at: new Date().toISOString() });
  }

  const hiddenFails = hid
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.status !== 'pass')
    .map(({ r, i }) => caseHtml(`Hidden test ${i + 1}`, problem.hidden_tests[i], r, names, { open: true }))
    .join('');

  el.innerHTML = `
    <div class="summary big ${all ? 'good' : 'bad'}">
      ${all ? '🎉 ' : ''}Score <strong>${passed}/${total}</strong>
      <span class="muted">· public ${count(pub)}/${pub.length} · hidden ${count(hid)}/${hid.length}</span>
    </div>
    ${hiddenFails ? `<h3>Failing hidden tests</h3>${hiddenFails}` : ''}
    <h3>Public tests</h3>
    ${pub.map((r, i) => caseHtml(`Public test ${i + 1}`, problem.public_tests[i], r, names, { open: r.status !== 'pass' })).join('')}`;
}

// ------------------------------------------------------------------ soft timer

class SoftTimer {
  constructor(date, el) {
    this.key = `timer:${date}`;
    this.el = el;
    this.valueEl = el.querySelector('.timer-value');
    this.state = store.get(this.key);
    this.wasOver = this.remaining() <= 0;
    el.querySelector('#timer-reset').onclick = () => this.reset();
    this.interval = setInterval(() => this.render(), 500);
    this.render();
  }

  remaining() {
    if (!this.state) return TIMER_SECONDS;
    return TIMER_SECONDS - Math.floor((Date.now() - this.state.start) / 1000);
  }

  start() {
    if (this.state) return;
    this.state = { start: Date.now() };
    store.set(this.key, this.state);
    this.render();
  }

  reset() {
    this.state = null;
    this.wasOver = false;
    store.remove(this.key);
    this.render();
  }

  render() {
    const rem = this.remaining();
    const abs = Math.abs(rem);
    const mmss = `${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
    this.el.classList.toggle('idle', !this.state);
    this.el.classList.toggle('over', rem <= 0);
    this.valueEl.textContent = rem < 0 ? `+${mmss}` : mmss;
    this.el.title = !this.state ? 'Soft 15-minute timer: starts when you type'
      : rem <= 0 ? "Time's up! Nothing is locked; keep going if you like." : 'Time remaining';
    if (rem <= 0 && !this.wasOver) {
      this.wasOver = true;
      toast("⏱ 15 minutes are up. Nothing is locked, so finish if you're close.");
    }
  }

  stop() { clearInterval(this.interval); }
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, 6000);
}

// ------------------------------------------------------------------ boot

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', () => cleanup());
route();
