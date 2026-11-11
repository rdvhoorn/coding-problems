#!/usr/bin/env python3
"""Validate the problem set.

    python3 scripts/validate.py                      # schema + index + backlog checks
    python3 scripts/validate.py --solutions DIR      # ...and run DIR/YYYY-MM-DD.py against all tests
    python3 scripts/validate.py --only 2026-11-16    # restrict to specific dates
    python3 scripts/validate.py --write-index        # regenerate problems/index.json from the files

Reference solutions live OUTSIDE the repo (one file per date, defining `solution`).
They are run with py/harness.py, i.e. with exactly the same argument decoding and
comparison rules as the browser. Requires numpy for problems that use `array_args`.

Exit code is non-zero if any error is found (warnings don't fail the run).
"""

import argparse
import ast
import datetime as dt
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROBLEMS = ROOT / "problems"
HARNESS = ROOT / "py" / "harness.py"
sys.path.insert(0, str(HARNESS.parent))
import harness  # noqa: E402

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TOPIC_RE = re.compile(r"^[a-z0-9][a-z0-9 -]*$")
DIFFICULTIES = {"easy", "medium", "hard"}
REQUIRED = {
    "date": str,
    "title": str,
    "difficulty": str,
    "topic": str,
    "description": str,
    "signature": str,
    "examples": list,
    "public_tests": list,
    "hidden_tests": list,
}
OPTIONAL = {"array_args": dict, "tolerance": dict}
DTYPES = {"float64", "float32", "int64", "int32", "bool"}

# Size rules (warnings): keep problems ~15 minutes with simple inputs.
MAX_PARAMS = 3
MAX_DESCRIPTION_CHARS = 1200
MAX_ARRAY_ELEMENTS = 50
MAX_ARRAY_DIMS = 2
SOLUTION_TIMEOUT_S = 60


class Report:
    def __init__(self):
        self.errors = []
        self.warnings = []

    def error(self, where, msg):
        self.errors.append(f"{where}: {msg}")

    def warn(self, where, msg):
        self.warnings.append(f"{where}: {msg}")


def iter_values(v):
    yield v
    if isinstance(v, list):
        for x in v:
            yield from iter_values(x)
    elif isinstance(v, dict) and not harness.is_float_tag(v):
        for x in v.values():
            yield from iter_values(x)


def count_leaves(v):
    if isinstance(v, list):
        return sum(count_leaves(x) for x in v)
    return 1


def check_json_value(v, where, rep):
    for x in iter_values(v):
        if isinstance(x, dict) and "$float" in x:
            if set(x) != {"$float"} or x["$float"] not in ("inf", "-inf", "nan"):
                rep.error(where, f"bad $float tag {x!r} (use 'inf', '-inf' or 'nan')")
        elif isinstance(x, float) and x != x:
            rep.error(where, "raw NaN in JSON; use {\"$float\": \"nan\"}")


def check_problem(path, rep):
    where = path.name
    try:
        p = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        rep.error(where, f"invalid JSON: {e}")
        return None
    if not isinstance(p, dict):
        rep.error(where, "top level must be an object")
        return None

    for key, typ in REQUIRED.items():
        if key not in p:
            rep.error(where, f"missing key '{key}'")
        elif not isinstance(p[key], typ):
            rep.error(where, f"'{key}' must be {typ.__name__}")
    for key, typ in OPTIONAL.items():
        if key in p and not isinstance(p[key], typ):
            rep.error(where, f"'{key}' must be {typ.__name__}")
    unknown = set(p) - set(REQUIRED) - set(OPTIONAL)
    if unknown:
        rep.error(where, f"unknown keys: {sorted(unknown)}")
    if rep.errors and any(e.startswith(where + ":") for e in rep.errors):
        return p

    # date
    if p["date"] != path.stem:
        rep.error(where, f"date '{p['date']}' does not match filename")
    try:
        d = dt.date.fromisoformat(p["date"])
        if d.weekday() > 3:
            rep.warn(where, f"{p['date']} is a {d.strftime('%A')} (challenges run Mon-Thu)")
    except ValueError:
        rep.error(where, f"invalid date '{p['date']}'")

    if not p["title"].strip():
        rep.error(where, "empty title")
    if p["difficulty"] not in DIFFICULTIES:
        rep.error(where, f"difficulty must be one of {sorted(DIFFICULTIES)}")
    if not TOPIC_RE.match(p["topic"]):
        rep.error(where, "topic must be a short lowercase label, e.g. 'losses'")
    if not p["description"].strip():
        rep.error(where, "empty description")
    elif len(p["description"]) > MAX_DESCRIPTION_CHARS:
        rep.warn(where, f"description is {len(p['description'])} chars (> {MAX_DESCRIPTION_CHARS}); keep it short")

    # signature
    params = None
    sig = p["signature"]
    if not sig.startswith("def solution(") or not sig.rstrip().endswith(":"):
        rep.error(where, "signature must look like 'def solution(...) -> T:'")
    else:
        try:
            params = harness.param_names(sig)
            tree = ast.parse(sig + "\n    pass\n").body[0]
            if tree.args.vararg or tree.args.kwarg or tree.args.kwonlyargs:
                rep.error(where, "signature must use plain positional parameters only")
        except (SyntaxError, ValueError) as e:
            rep.error(where, f"signature does not parse: {e}")
    if params is not None and len(params) > MAX_PARAMS:
        rep.warn(where, f"{len(params)} parameters (> {MAX_PARAMS}); keep inputs simple")

    # array_args / tolerance
    for name, dtype in (p.get("array_args") or {}).items():
        if params is not None and name not in params:
            rep.error(where, f"array_args names unknown parameter '{name}'")
        if dtype not in DTYPES:
            rep.error(where, f"array_args['{name}'] dtype '{dtype}' not in {sorted(DTYPES)}")
    tol = p.get("tolerance") or {}
    if set(tol) - {"rel", "abs"} or any(not isinstance(v, (int, float)) or v < 0 for v in tol.values()):
        rep.error(where, "tolerance must be {'rel': float, 'abs': float}")

    # tests
    if not p["examples"]:
        rep.warn(where, "no examples")
    if not p["public_tests"]:
        rep.error(where, "needs at least one public test")
    elif not 2 <= len(p["public_tests"]) <= 5:
        rep.warn(where, f"{len(p['public_tests'])} public tests (aim for ~3)")
    if not p["hidden_tests"]:
        rep.error(where, "needs at least one hidden test")
    elif not 6 <= len(p["hidden_tests"]) <= 12:
        rep.warn(where, f"{len(p['hidden_tests'])} hidden tests (aim for 6-10)")

    seen_args = {}
    for kind in ("examples", "public_tests", "hidden_tests"):
        for i, t in enumerate(p[kind]):
            tw = f"{where} {kind}[{i}]"
            if not isinstance(t, dict) or "args" not in t or "expected" not in t:
                rep.error(tw, "each test needs 'args' and 'expected'")
                continue
            allowed = {"args", "expected"} | ({"explanation"} if kind == "examples" else set())
            if set(t) - allowed:
                rep.error(tw, f"unexpected keys {sorted(set(t) - allowed)}")
            if not isinstance(t["args"], list):
                rep.error(tw, "'args' must be a list of positional arguments")
                continue
            if params is not None and len(t["args"]) != len(params):
                rep.error(tw, f"{len(t['args'])} args but signature has {len(params)} parameters")
            check_json_value(t["args"], tw, rep)
            check_json_value(t["expected"], tw, rep)
            for a in t["args"]:
                if isinstance(a, list):
                    shape = harness.shape_of(a)
                    if shape is not None and len(shape) > MAX_ARRAY_DIMS:
                        rep.warn(tw, f"argument with {len(shape)} dims (> {MAX_ARRAY_DIMS})")
                    if count_leaves(a) > MAX_ARRAY_ELEMENTS:
                        rep.warn(tw, f"argument with {count_leaves(a)} elements (> {MAX_ARRAY_ELEMENTS})")
            key = json.dumps(t["args"], sort_keys=True)
            if kind != "examples":
                if key in seen_args:
                    rep.warn(tw, f"duplicate args (same as {seen_args[key]})")
                seen_args[key] = f"{kind}[{i}]"
    return p


def check_index(problems, rep, write):
    entries = [
        {"date": p["date"], "title": p["title"], "difficulty": p["difficulty"], "topic": p["topic"]}
        for p in sorted(problems, key=lambda p: p["date"])
    ]
    index_path = PROBLEMS / "index.json"
    if write:
        index_path.write_text(json.dumps(entries, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"wrote {index_path.relative_to(ROOT)} ({len(entries)} entries)")
        return
    try:
        current = json.loads(index_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        rep.error("index.json", "missing (run with --write-index)")
        return
    except json.JSONDecodeError as e:
        rep.error("index.json", f"invalid JSON: {e}")
        return
    if current != entries:
        rep.error("index.json", "out of date with problem files (run with --write-index)")


def check_backlog(problems, rep):
    path = PROBLEMS / "backlog.json"
    if not path.exists():
        rep.warn("backlog.json", "missing")
        return
    try:
        items = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        rep.error("backlog.json", f"invalid JSON: {e}")
        return
    if not isinstance(items, list):
        rep.error("backlog.json", "must be a list")
        return
    dates = {p["date"] for p in problems}
    ids = set()
    unused = 0
    for i, it in enumerate(items):
        w = f"backlog.json[{i}]"
        if not isinstance(it, dict) or set(it) != {"id", "idea", "topic", "difficulty", "used_on"}:
            rep.error(w, "needs exactly: id, idea, topic, difficulty, used_on")
            continue
        if it["id"] in ids:
            rep.error(w, f"duplicate id '{it['id']}'")
        ids.add(it["id"])
        if it["difficulty"] not in DIFFICULTIES:
            rep.error(w, f"bad difficulty '{it['difficulty']}'")
        if it["used_on"] is None:
            unused += 1
        elif it["used_on"] not in dates:
            rep.error(w, f"used_on {it['used_on']} has no problem file")
    if unused < 20:
        rep.warn("backlog.json", f"only {unused} unused ideas (keep >= 20)")


def check_solution(path, sol_path, rep):
    where = f"{path.name} (reference solution)"
    try:
        proc = subprocess.run(
            [sys.executable, str(HARNESS), str(path), str(sol_path)],
            capture_output=True, text=True, timeout=SOLUTION_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired:
        rep.error(where, f"timed out after {SOLUTION_TIMEOUT_S}s")
        return 0, 0
    if proc.returncode != 0:
        rep.error(where, f"harness crashed:\n{proc.stderr.strip()}")
        return 0, 0
    results = json.loads(proc.stdout)
    passed = sum(r["status"] == "pass" for r in results)
    for r in results:
        if r["status"] != "pass":
            detail = r.get("message") or r.get("error") or r["status"]
            actual = f" actual={json.dumps(r['actual'])}" if "actual" in r else ""
            rep.error(where, f"{r['kind']}[{r['index']}] {r['status']}: {detail}{actual}")
    return passed, len(results)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--solutions", type=Path, help="directory with YYYY-MM-DD.py reference solutions")
    ap.add_argument("--only", nargs="+", metavar="DATE", help="only check these dates (solutions + schema)")
    ap.add_argument("--write-index", action="store_true", help="regenerate problems/index.json")
    args = ap.parse_args()

    rep = Report()
    files = sorted(f for f in PROBLEMS.glob("*.json") if DATE_RE.match(f.stem))
    problems = []
    titles = {}
    for f in files:
        p = check_problem(f, rep)
        if p is None or not all(k in p for k in REQUIRED):
            continue
        problems.append(p)
        t = p["title"].strip().lower()
        if t in titles:
            rep.error(f.name, f"duplicate title (also {titles[t]})")
        titles[t] = f.name

    check_index(problems, rep, args.write_index)
    check_backlog(problems, rep)

    if args.solutions:
        selected = [f for f in files if not args.only or f.stem in args.only]
        for f in selected:
            sol = args.solutions / f"{f.stem}.py"
            if not sol.exists():
                if args.only:
                    rep.error(f.name, f"no reference solution at {sol}")
                else:
                    rep.warn(f.name, f"no reference solution at {sol}")
                continue
            passed, total = check_solution(f, sol, rep)
            print(f"  {f.stem}: reference solution {passed}/{total} tests passed")

    for w in rep.warnings:
        print(f"WARNING {w}")
    for e in rep.errors:
        print(f"ERROR   {e}")
    print(f"{len(files)} problem file(s), {len(rep.errors)} error(s), {len(rep.warnings)} warning(s)")
    return 1 if rep.errors else 0


if __name__ == "__main__":
    sys.exit(main())
