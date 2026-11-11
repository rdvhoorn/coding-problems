import {
  amsterdamToday, prettyDate, escapeHtml, pyRepr, paramNames, formatArgs, stubFor, store,
  renderMarkdown, CHALLENGE_DAYS,
} from './util.js';
import { Runner } from './runner.js';
import { createEditor } from './editor.js';
import { assist } from './assist.js';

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
  const autocompleteOn = store.get('pref:autocomplete', true);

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
      </div>
      <div class="pane workspace">
        <div class="toolbar">
          <div class="timer" id="timer" title="Soft 15-minute timer: starts when you type">
            <span class="timer-value">15:00</span>
            <button class="icon" id="timer-reset" title="Reset timer">↺</button>
          </div>
          <span class="save-state muted small" id="save-state"></span>
          <span class="spacer"></span>
          <label class="toggle small" title="Jedi-powered completions and parameter hints">
            <input type="checkbox" id="autocomplete" ${autocompleteOn ? 'checked' : ''}> Autocomplete
          </label>
          <button class="btn secondary" id="reset-code" title="Replace your code with the starting stub">Reset code</button>
          <button class="btn" id="run" title="Run public tests (Ctrl/Cmd+Enter)">Run</button>
          <button class="btn primary" id="submit" title="Run all tests (Ctrl/Cmd+Shift+Enter)">Submit</button>
        </div>
        <div class="editor" id="editor"><p class="muted pad">Loading editor…</p></div>
        <div class="tests-panel" id="tests"></div>
      </div>
    </section>`;

  const tests = new TestsPanel(document.getElementById('tests'), problem, names);

  // ---- editor + autosave
  const codeKey = `code:${date}`;
  const editor = await createEditor(document.getElementById('editor'), store.get(codeKey) ?? stubFor(problem));
  if (token !== routeToken) { editor.dispose(); return; } // navigated away while loading

  const best = store.get(`score:${date}`);
  const solvedAt = best && best.passed === best.total ? Date.parse(best.at) : null;
  const timer = new SoftTimer(date, document.getElementById('timer'), solvedAt);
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

  // ---- autocomplete toggle
  const applyAutocomplete = (on) => {
    editor.setAutocomplete(on);
    if (on) runner.ready.then(() => assist.start(), () => {});
  };
  applyAutocomplete(autocompleteOn);
  document.getElementById('autocomplete').onchange = (e) => {
    store.set('pref:autocomplete', e.target.checked);
    applyAutocomplete(e.target.checked);
    editor.focus();
  };

  // ---- run / submit
  const runBtn = document.getElementById('run');
  const submitBtn = document.getElementById('submit');
  let busy = false;

  async function execute(kind) {
    if (busy) return;
    busy = true;
    runBtn.disabled = submitBtn.disabled = true;
    saveNow();
    const code = editor.getValue();
    const all = kind === 'run' ? problem.public_tests : [...problem.public_tests, ...problem.hidden_tests];
    const progress = (n) => tests.setSummary(
      runner.info ? `Running test ${Math.min(n + 1, all.length)}/${all.length}…` : 'Waiting for Python to load…', 'muted');
    progress(0);
    try {
      const results = await runner.run(code, problem, all, (i) => progress(i + 1));
      const nPub = problem.public_tests.length;
      const pub = results.slice(0, nPub);
      tests.setPublicResults(pub);
      if (kind === 'run') {
        const passed = count(pub);
        tests.setHiddenResults(null);
        tests.setSummary(`Public <strong>${passed}/${pub.length}</strong> passed${passed === pub.length ? ' · try Submit!' : ''}`,
          passed === pub.length ? 'good' : 'bad');
      } else {
        // Hidden tests: only pass/fail ever reaches the page.
        const hidden = results.slice(nPub).map((r) => r.status === 'pass');
        const passed = count(pub) + hidden.filter(Boolean).length;
        const total = results.length;
        tests.setHiddenResults(hidden);
        tests.setSummary(`${passed === total ? '🎉 ' : ''}Score <strong>${passed}/${total}</strong>
          <span class="muted">· public ${count(pub)}/${pub.length} · hidden ${hidden.filter(Boolean).length}/${hidden.length}</span>`,
        passed === total ? 'good' : 'bad');
        saveBestScore(date, passed, total);
        if (passed === total) timer.stop();
      }
    } catch (e) {
      tests.setSummary(`Could not run your code: ${escapeHtml(e.message)}`, 'bad');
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
    timer.dispose();
    editor.dispose();
  };
  editor.focus();
}

function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } }

function count(results) {
  return results.filter((r) => r.status === 'pass').length;
}

function saveBestScore(date, passed, total) {
  const best = store.get(`score:${date}`);
  if (!best || passed > best.passed || best.total !== total) {
    store.set(`score:${date}`, { passed, total, at: new Date().toISOString() });
  }
}

// ------------------------------------------------------------------ tests panel

const STATUS_LABEL = { pass: '✓ Passed', fail: '✗ Wrong answer', error: '⚠ Error', timeout: '⏱ Timeout' };
const STATUS_MARK = { pass: '✓', fail: '✗', error: '⚠', timeout: '⏱' };

/** Always-visible panel under the editor: one tab per public test, plus hidden pass/fail chips. */
class TestsPanel {
  constructor(el, problem, names) {
    this.el = el;
    this.problem = problem;
    this.names = names;
    this.results = problem.public_tests.map(() => null);
    this.hidden = null;
    this.active = 0;
    el.innerHTML = `
      <div class="tests-head">
        <div class="tabs" role="tablist"></div>
        <div class="tests-summary muted">Run checks the public tests; Submit also runs the hidden ones.</div>
      </div>
      <div class="tests-body"></div>
      <div class="hidden-row"></div>`;
    this.tabsEl = el.querySelector('.tabs');
    this.summaryEl = el.querySelector('.tests-summary');
    this.bodyEl = el.querySelector('.tests-body');
    this.hiddenEl = el.querySelector('.hidden-row');
    this.tabsEl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (b) { this.active = Number(b.dataset.i); this.render(); }
    });
    this.render();
  }

  setSummary(html, cls = '') {
    this.summaryEl.className = `tests-summary ${cls}`;
    this.summaryEl.innerHTML = html;
  }

  setPublicResults(results) {
    this.results = results;
    const firstBad = results.findIndex((r) => r.status !== 'pass');
    if (firstBad >= 0) this.active = firstBad;
    this.render();
  }

  /** `hidden`: array of booleans (pass/fail) or null. Nothing else about hidden tests is shown. */
  setHiddenResults(hidden) {
    this.hidden = hidden;
    this.render();
  }

  render() {
    this.tabsEl.innerHTML = this.problem.public_tests.map((_, i) => {
      const r = this.results[i];
      return `<button role="tab" data-i="${i}" class="tab ${i === this.active ? 'active' : ''} ${r ? r.status : ''}"
        aria-selected="${i === this.active}">${r ? `<span class="mark">${STATUS_MARK[r.status] ?? ''}</span> ` : ''}Case ${i + 1}</button>`;
    }).join('');

    const t = this.problem.public_tests[this.active];
    const r = this.results[this.active];
    const rows = [];
    if (r) rows.push(`<div class="case-status ${r.status}">${STATUS_LABEL[r.status] ?? escapeHtml(r.status)}</div>`);
    rows.push(kv('Input', formatArgs(t.args, this.names)));
    rows.push(kv('Expected', pyRepr(t.expected)));
    if (r && 'actual' in r) rows.push(kv('Actual', pyRepr(r.actual)));
    if (r?.message) rows.push(kv('Note', r.message));
    if (r?.error) rows.push(kv('Error', r.error, 'err'));
    if (r?.stdout) rows.push(kv('stdout', r.stdout));
    this.bodyEl.innerHTML = rows.join('');

    const n = this.problem.hidden_tests.length;
    if (!this.hidden) {
      this.hiddenEl.innerHTML = `<span class="label">Hidden</span><span class="muted small">${n} hidden test${n === 1 ? '' : 's'} run on Submit (pass/fail only)</span>`;
    } else {
      this.hiddenEl.innerHTML = `<span class="label">Hidden</span>` + this.hidden.map((ok, i) =>
        `<span class="chip ${ok ? 'pass' : 'fail'}">#${i + 1} ${ok ? '✓' : '✗'}</span>`).join('');
    }
  }
}

function kv(label, text, cls = '') {
  return `<div class="kv"><span>${escapeHtml(label)}</span><pre class="code ${cls}">${escapeHtml(text)}</pre></div>`;
}

// ------------------------------------------------------------------ soft timer

class SoftTimer {
  /** `solvedAt` (ms): when a perfect score was first saved, used to freeze timers from before stop() existed. */
  constructor(date, el, solvedAt = null) {
    this.key = `timer:${date}`;
    this.el = el;
    this.valueEl = el.querySelector('.timer-value');
    this.state = store.get(this.key);
    if (this.state && !this.state.stoppedAt && solvedAt && solvedAt >= this.state.start) {
      this.state.stoppedAt = solvedAt;
      store.set(this.key, this.state);
    }
    this.wasOver = this.remaining() <= 0;
    el.querySelector('#timer-reset').onclick = () => this.reset();
    this.interval = setInterval(() => this.render(), 500);
    this.render();
  }

  elapsed() {
    if (!this.state) return 0;
    return Math.floor(((this.state.stoppedAt ?? Date.now()) - this.state.start) / 1000);
  }

  remaining() {
    return TIMER_SECONDS - this.elapsed();
  }

  start() {
    if (this.state) return;
    this.state = { start: Date.now() };
    store.set(this.key, this.state);
    this.render();
  }

  /** Freeze the timer (perfect score). Stays frozen until reset. */
  stop() {
    if (!this.state || this.state.stoppedAt) return;
    this.state.stoppedAt = Date.now();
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
    const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    const stopped = Boolean(this.state?.stoppedAt);
    const rem = this.remaining();
    this.el.classList.toggle('idle', !this.state);
    this.el.classList.toggle('stopped', stopped);
    this.el.classList.toggle('over', !stopped && rem <= 0);
    if (stopped) {
      this.valueEl.textContent = `✓ ${fmt(this.elapsed())}`;
      this.el.title = `Solved in ${fmt(this.elapsed())}`;
      return;
    }
    this.valueEl.textContent = rem < 0 ? `+${fmt(-rem)}` : fmt(rem);
    this.el.title = !this.state ? 'Soft 15-minute timer: starts when you type'
      : rem <= 0 ? "Time's up! Nothing is locked; keep going if you like." : 'Time remaining';
    if (rem <= 0 && !this.wasOver) {
      this.wasOver = true;
      toast("⏱ 15 minutes are up. Nothing is locked, so finish if you're close.");
    }
  }

  dispose() { clearInterval(this.interval); }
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
