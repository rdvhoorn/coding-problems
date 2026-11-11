# Daily Code Challenge

A small personal portal for keeping hands-on ML coding skills sharp. Every **Monday to Thursday** it serves one
short problem: an ML concept (one-hot encoding, masked cross-entropy, a prefix-LM mask, …) to turn into
Python/NumPy in about **15 minutes**. You solve it by hand in the browser and check it against public and hidden
tests. Python runs in your browser via [Pyodide](https://pyodide.org) in a Web Worker. There is no backend.

A scheduled Claude task writes the next week's 4 problems every Sunday evening and pushes them to `main`
(see [`docs/weekly-job.md`](docs/weekly-job.md)).

## Using it

- **Today**: the problem for today's date in Europe/Amsterdam. Fri–Sun shows "No challenge today".
- The **tests panel** under the editor always shows the public test cases as tabs (input + expected). After a run,
  each tab also shows the actual value, any error and stdout.
- **Run** (`Ctrl/Cmd+Enter`) runs the public tests.
- **Submit** (`Ctrl/Cmd+Shift+Enter`) runs public + hidden tests and shows your score. Hidden tests only ever
  report **pass/fail** (a row of ✓/✗ chips). Their inputs, expected values and errors are never shown.
- **Timer**: a soft 15-minute countdown that starts on your first keystroke. When it hits zero it tells you and
  keeps counting overtime; nothing is locked. A perfect Submit **stops** it and shows your solve time (✓ 11:32).
  ↺ resets it.
- **Autocomplete**: completions and parameter hints (including NumPy, e.g. `np.` and `x.` on `np.ndarray`
  parameters) come from [Jedi](https://jedi.readthedocs.io), running in a second Pyodide worker. It loads a few
  seconds after the page. Turn it off with the *Autocomplete* checkbox to practise fully by hand.
- Each test has a **2 s time limit**. An infinite loop kills and restarts the Python worker instead of freezing
  the tab. After two timeouts in a row the remaining tests are skipped.
- Your code, best score and timer are saved per day in this browser's `localStorage`.
- **Archive** lists all past problems (future ones stay hidden) with your best score.

Hidden tests are never *rendered*, but they are in the problem JSON the page downloads. This is
a personal tool, so that's fine; just don't open DevTools.

## Run locally

No build step: it's static files.

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>. Pyodide, NumPy, Monaco, marked and KaTeX load from `cdn.jsdelivr.net`.

## Hosting (GitHub Pages)

Settings → Pages → *Build and deployment* → Source: **Deploy from a branch** → Branch **`main`**, folder **`/ (root)`**.
Every push to `main` redeploys automatically. `.nojekyll` makes Pages serve the files as-is.

## Repository layout

```
index.html, css/, js/          the static site (no build)
  js/app.js                    routing, problem view, results, timer, persistence
  js/runner.js / js/worker.js  Pyodide worker + per-test timeout
  js/editor.js                 Monaco editor (textarea fallback) + completion providers
  js/assist.js / assist-worker.js  Jedi autocomplete in a separate Pyodide worker
py/harness.py                  test harness shared by the browser and validate.py
py/assist.py                   Jedi completions / signature help (with NumPy runtime fallbacks)
problems/YYYY-MM-DD.json       one problem per challenge day
problems/index.json            list of all problems (generated, used by the archive)
problems/backlog.json          one-line idea backlog for the weekly job
scripts/validate.py            schema / index / backlog checks + reference-solution runner
docs/weekly-job.md             instructions for the weekly generation job
```

## Problem format

One file per day: `problems/YYYY-MM-DD.json`.

```json
{
  "date": "2026-11-12",
  "title": "Masked Cross-Entropy",
  "difficulty": "medium",
  "topic": "losses",
  "description": "Markdown with $\\LaTeX$ math. States the formula, shapes, dtypes and edge-case rules.",
  "signature": "def solution(logits: np.ndarray, targets: np.ndarray, mask: np.ndarray) -> float:",
  "array_args": {"logits": "float64", "targets": "int64", "mask": "bool"},
  "tolerance": {"rel": 1e-6, "abs": 1e-6},
  "examples": [
    {"args": [[[0.0, 0.0]], [1], [true]], "expected": 0.69314718, "explanation": "Uniform over 2 classes: log 2."}
  ],
  "public_tests": [ {"args": [[[0.0, 0.0]], [1], [true]], "expected": 0.69314718} ],
  "hidden_tests": [ {"args": [[[1.0, 2.0]], [0], [false]], "expected": 0.0} ]
}
```

| key | required | meaning |
| --- | --- | --- |
| `date` | yes | `YYYY-MM-DD`, must match the filename. Mon–Thu. |
| `title` | yes | Short, unique across all problems. |
| `difficulty` | yes | `easy`, `medium` or `hard`. The week ramps Mon easy → Thu medium. |
| `topic` | yes | Short lowercase label, e.g. `losses`, `masks`, `metrics`, `optimizers`. |
| `description` | yes | Markdown. `$…$` inline and `$$…$$` display math (KaTeX). |
| `signature` | yes | One line: `def solution(a: T, b: U) -> R:`. Plain positional parameters only. |
| `array_args` | no | `{param: dtype}`. These args arrive as `np.asarray(value, dtype)`; the rest arrive as plain Python. Dtypes: `float64`, `float32`, `int64`, `int32`, `bool`. |
| `tolerance` | no | Float tolerance, default `{"rel": 1e-6, "abs": 1e-6}`. |
| `examples` | yes | Shown with an optional `explanation`. Also checked by `validate.py`. |
| `public_tests` | yes | ~3. Shown in the UI and run by **Run**. |
| `hidden_tests` | yes | 6–10 edge cases (empty input, single element, ties, large values, all masked, …). Run on **Submit**. |

Values:

- `args` is a list of positional arguments, all JSON-serialisable.
- **Non-finite floats** can't be expressed in JSON, so they are written as `{"$float": "-inf"}`, `{"$float": "inf"}`
  or `{"$float": "nan"}`. This works both in `args` and `expected`.
- The editor starts with `import numpy as np` plus the signature and `pass`.

How results are compared (`py/harness.py`):

1. The return value is normalised. NumPy arrays and scalars become Python lists and numbers via `.tolist()`, and
   tuples become lists. The result is then JSON round-tripped.
2. Lists are compared element by element. A shape mismatch is reported as such.
3. Numbers are compared with `math.isclose` using the tolerance; `1` and `1.0` are equal.
4. Booleans must be booleans (`True` ≠ `1`). `nan` equals `nan`, and `±inf` must match exactly.

Reference solutions are **never committed**, so the repo stays spoiler-free.

### Size rules (keep it a 15-minute problem)

- **One function, one concept**, roughly 5–20 lines of solution.
- **Simple inputs**: 1–3 arguments, each a small list or ≤ 2-D array (≤ ~50 numbers), an int, a float or a short
  string. No config dicts, no 3-D tensors.
- **Short description**: one paragraph plus the formula, the shapes, and one or two explicit edge-case rules
  (ties, empty input, all-masked).
- **Give the maths.** The skill being trained is turning a spec into code, not remembering formulas.
- **Deterministic**: no randomness. Anything random (dropout mask, samples) is passed in as an argument.
- Cut big ideas down to a single step: "one Adam update", not "train with Adam"; "the mask", not "full attention".

`validate.py` warns when a problem breaks the measurable parts of these rules.

## Validating

```bash
pip install numpy                      # needed for --solutions
python3 scripts/validate.py            # schema, index.json and backlog checks
python3 scripts/validate.py --write-index
python3 scripts/validate.py --solutions /path/outside/repo/solutions
python3 scripts/validate.py --solutions DIR --only 2026-11-16 2026-11-17
```

The `--solutions` directory holds `YYYY-MM-DD.py` files that each define `solution`. Every example, public and hidden
test is run against them through `py/harness.py`, with exactly the same rules as the browser. The script exits
non-zero on any error. CI runs the schema checks on every push.

## Idea backlog

`problems/backlog.json` holds one-line problem ideas, so the weekly job doesn't repeat itself:

```json
{"id": "adam-step", "idea": "One Adam update with bias correction at step t", "topic": "optimizers", "difficulty": "medium", "used_on": null}
```

`used_on` is set to the problem date when an idea is used. Add ideas any time; the job keeps ≥ 20 unused.
