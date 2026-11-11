# Weekly generation job

This is the procedure the scheduled Claude task follows every Sunday evening (Europe/Amsterdam). It writes the
next 4 problems (Mon–Thu), verifies them against reference solutions in real Python, and pushes them to `main`.
GitHub Pages then redeploys. Read [`README.md`](../README.md) first for the problem format and **size rules**.

The repository owner explicitly wants this job to commit **directly to `main`**: no branch, no pull request.

## 1. Set up

```bash
git checkout main && git pull origin main
python3 -c "import numpy" 2>/dev/null || pip install numpy
python3 scripts/validate.py          # must pass before you change anything
```

## 2. Pick the dates

- `MON` is the nearest Monday **on or after** today in Europe/Amsterdam. On a Sunday run that is tomorrow.
- The targets are `MON`, `MON+1`, `MON+2` and `MON+3`.
- Skip any date that already has a `problems/<date>.json`. If all four exist, stop: there is nothing to do.

## 3. Pick the ideas

- Read `problems/index.json` (past titles and topics) and `problems/backlog.json`.
- Choose one unused backlog idea (`used_on: null`) per target date:
  - Difficulty ramps **Mon easy → Tue easy → Wed medium → Thu medium**.
  - The 4 problems have 4 **different topics**, and ideally none of the topics from the previous week.
  - The title and concept must not repeat anything already in `index.json`.
- If an idea is too big for 15 minutes, cut it down to one step. Don't stretch the time limit.
- Mostly ML concepts in Python/NumPy. An occasional classic algorithm on arrays/strings is fine for variety.

## 4. Write each problem

Write `problems/<date>.json` following the README format. Checklist:

- [ ] One function, 1–3 simple arguments, solvable in ~15 minutes (5–20 lines).
- [ ] The description gives the **formula**, the **shapes/dtypes** of inputs and output, and explicit rules for
      ties, empty input and other edge cases. Keep it short.
- [ ] `array_args` is set for parameters that should arrive as NumPy arrays.
- [ ] The return type is stated: Python `float`, a bool array, etc. Booleans are compared strictly.
- [ ] 1–2 `examples` with an `explanation`. Work out their expected values **by hand**, not with the reference
      solution.
- [ ] ~3 `public_tests` (examples may be reused) and 6–10 `hidden_tests` covering edge cases: empty, single
      element, ties, all masked, large magnitudes (stability), negative values, etc.
- [ ] Use `{"$float": "-inf"}` / `inf` / `nan` for non-finite floats.
- [ ] Avoid tests that sit right on a floating-point boundary, e.g. a cumulative sum exactly equal to a threshold.
- [ ] Round float expectations to ~8 decimals. The default tolerance is 1e-6.

Tip: generate the tests' `expected` values with a small script outside the repo that imports `py/harness.py`
(`harness.to_json_value(...)` produces the exact JSON encoding). Then verify them with a **separately written**
reference solution, as in step 5.

## 5. Verify with reference solutions (mandatory)

Write a reference solution per date **outside the repo**, e.g. `/tmp/solutions/<date>.py` defining `solution`.
Write it independently of whatever produced the expected values: for example, vectorised NumPy versus plain loops.

```bash
python3 scripts/validate.py --write-index
python3 scripts/validate.py --solutions /tmp/solutions --only <date1> <date2> <date3> <date4>
python3 scripts/validate.py --solutions /tmp/solutions
```

- Every example, public test and hidden test must pass.
- If anything fails, work out whether the test or the solution is wrong, and fix it.
- If you can't make a problem pass, **replace it** with a different idea.
- **Never commit or push a problem with a failing test.**
- Fix any warnings about the size rules.
- Do not commit reference solutions.

## 6. Update the backlog

- In `problems/backlog.json`, set `used_on` to the date for each idea you used.
- Append fresh one-line ideas until there are at least 20 with `used_on: null`. Ideas must fit the size rules,
  have unique `id`s, and spread across topics.
- Run `python3 scripts/validate.py` again. It must report 0 errors.

## 7. Commit and push to main

```bash
git add problems/
git commit -m "Add problems for <MON> – <THU>"
git push origin main
```

If the push fails because `main` moved, run `git pull --rebase origin main`, re-run `validate.py`, and push again.
Retry on network errors with a short backoff.

## 8. Report

Finish with a short summary: the dates, titles, difficulty and topic of each problem, the validation result, and
the pushed commit.
