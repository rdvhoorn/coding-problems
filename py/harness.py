"""Test harness shared by the browser (Pyodide worker) and scripts/validate.py.

One source of truth for:
  * decoding test arguments from JSON (incl. non-finite floats and NumPy array args)
  * normalising a solution's return value to JSON-compatible data
  * comparing actual vs expected (float tolerance, shape-aware messages)

Non-finite floats are encoded in JSON as {"$float": "inf" | "-inf" | "nan"}.

CLI (used by validate.py):
    python py/harness.py PROBLEM.json SOLUTION.py
prints a JSON list of per-test results to stdout.
"""

import ast
import contextlib
import io
import json
import math
import sys
import traceback

DEFAULT_TOLERANCE = {"rel": 1e-6, "abs": 1e-6}
MAX_STDOUT = 4000
SOLUTION_FILENAME = "<solution>"


# --------------------------------------------------------------------------- #
# JSON <-> Python values
# --------------------------------------------------------------------------- #

def is_float_tag(v):
    return isinstance(v, dict) and len(v) == 1 and "$float" in v


def decode(v):
    """JSON value -> Python value ($float tags become real floats)."""
    if is_float_tag(v):
        return float(v["$float"])
    if isinstance(v, list):
        return [decode(x) for x in v]
    if isinstance(v, dict):
        return {k: decode(x) for k, x in v.items()}
    return v


def _float_tag(x):
    if math.isnan(x):
        return {"$float": "nan"}
    return {"$float": "inf" if x > 0 else "-inf"}


def normalize(v, _depth=0):
    """Python value (possibly NumPy) -> JSON-compatible value with $float tags."""
    if _depth > 50:
        raise TypeError("result is nested too deeply")
    # NumPy arrays and NumPy scalars (checked without importing numpy)
    if type(v).__module__ == "numpy" and hasattr(v, "tolist"):
        v = v.tolist()
    if v is None or isinstance(v, (bool, str)):
        return v
    if isinstance(v, int):
        return int(v)
    if isinstance(v, float):
        return v if math.isfinite(v) else _float_tag(v)
    if isinstance(v, (list, tuple)):
        return [normalize(x, _depth + 1) for x in v]
    if isinstance(v, dict):
        out = {}
        for k, x in v.items():
            if not isinstance(k, str):
                raise TypeError(f"dict keys must be str, got {type(k).__name__}")
            out[k] = normalize(x, _depth + 1)
        return out
    raise TypeError(f"return value of type {type(v).__name__} is not JSON-serializable")


def to_json_value(v):
    """normalize() + JSON round-trip (tuples -> lists, etc.)."""
    return json.loads(json.dumps(normalize(v), allow_nan=False))


# --------------------------------------------------------------------------- #
# Comparison
# --------------------------------------------------------------------------- #

def shape_of(v):
    """Shape of a rectangular nested list, or None if not rectangular."""
    if not isinstance(v, list):
        return ()
    if not v:
        return (0,)
    inner = [shape_of(x) for x in v]
    if any(s is None or s != inner[0] for s in inner):
        return None
    return (len(v),) + inner[0]


def _fmt_shape(s):
    if s is None:
        return "ragged"
    return "(" + ", ".join(str(n) for n in s) + ("," if len(s) == 1 else "") + ")"


def _type_name(v):
    if is_float_tag(v):
        return "float"
    if v is None:
        return "None"
    return {bool: "bool", int: "int", float: "float", str: "str", list: "list", dict: "dict"}.get(
        type(v), type(v).__name__
    )


def _path_str(path):
    return "".join(f"[{p!r}]" if isinstance(p, str) else f"[{p}]" for p in path)


def compare(expected, actual, tol=None, _path=()):
    """Compare JSON-compatible values. Returns (ok, message)."""
    tol = tol or DEFAULT_TOLERANCE
    where = f" at {_path_str(_path)}" if _path else ""

    # Non-finite floats
    if is_float_tag(expected) or is_float_tag(actual):
        if is_float_tag(expected) and is_float_tag(actual) and expected["$float"] == actual["$float"]:
            return True, ""
        return False, f"value mismatch{where}"

    # Booleans are not numbers here
    if isinstance(expected, bool) or isinstance(actual, bool):
        if isinstance(expected, bool) and isinstance(actual, bool):
            return (expected == actual), ("" if expected == actual else f"value mismatch{where}")
        return False, f"type mismatch{where}: expected {_type_name(expected)}, got {_type_name(actual)}"

    # Numbers (int and float compare numerically)
    if isinstance(expected, (int, float)):
        if not isinstance(actual, (int, float)):
            return False, f"type mismatch{where}: expected a number, got {_type_name(actual)}"
        if isinstance(expected, int) and isinstance(actual, int):
            ok = expected == actual
        else:
            ok = math.isclose(float(expected), float(actual), rel_tol=tol.get("rel", 1e-6), abs_tol=tol.get("abs", 1e-6))
        return ok, ("" if ok else f"value mismatch{where}")

    if isinstance(expected, list):
        if not isinstance(actual, list):
            return False, f"type mismatch{where}: expected a list/array, got {_type_name(actual)}"
        if not _path:
            es, as_ = shape_of(expected), shape_of(actual)
            if es != as_:
                return False, f"shape mismatch: expected {_fmt_shape(es)}, got {_fmt_shape(as_)}"
        if len(expected) != len(actual):
            return False, f"length mismatch{where}: expected {len(expected)}, got {len(actual)}"
        for i, (e, a) in enumerate(zip(expected, actual)):
            ok, msg = compare(e, a, tol, _path + (i,))
            if not ok:
                return ok, msg
        return True, ""

    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return False, f"type mismatch{where}: expected dict, got {_type_name(actual)}"
        if set(expected) != set(actual):
            return False, f"key mismatch{where}: expected {sorted(expected)}, got {sorted(actual)}"
        for k in expected:
            ok, msg = compare(expected[k], actual[k], tol, _path + (k,))
            if not ok:
                return ok, msg
        return True, ""

    # str / None
    if type(expected) is not type(actual):
        return False, f"type mismatch{where}: expected {_type_name(expected)}, got {_type_name(actual)}"
    ok = expected == actual
    return ok, ("" if ok else f"value mismatch{where}")


# --------------------------------------------------------------------------- #
# Running a solution
# --------------------------------------------------------------------------- #

def param_names(signature):
    """Parameter names from a 'def solution(...) -> ...:' line."""
    tree = ast.parse(signature.strip() + "\n    pass\n")
    fn = tree.body[0]
    if not isinstance(fn, ast.FunctionDef):
        raise ValueError("signature is not a function definition")
    a = fn.args
    return [p.arg for p in a.posonlyargs + a.args]


def _format_user_error(exc):
    """Traceback limited to frames from the user's code."""
    frames = [f for f in traceback.extract_tb(exc.__traceback__) if f.filename == SOLUTION_FILENAME]
    lines = []
    if frames:
        lines.append("Traceback (your code):")
        for f in frames:
            lines.append(f"  line {f.lineno}, in {f.name}")
            if f.line:
                lines.append(f"    {f.line.strip()}")
    lines.extend(traceback.format_exception_only(type(exc), exc))
    return "\n".join(l.rstrip("\n") for l in lines)


class Session:
    """Holds one compiled copy of the user's code for one problem."""

    def __init__(self, code, problem):
        self.problem = problem
        self.params = param_names(problem["signature"])
        self.array_args = problem.get("array_args") or {}
        self.tol = {**DEFAULT_TOLERANCE, **(problem.get("tolerance") or {})}
        self.fn = None
        self.load_error = None
        self.load_stdout = ""
        if self.array_args:
            import numpy  # noqa: F401  (warm import so user code's import is instant)
        buf = io.StringIO()
        ns = {"__name__": "__solution__"}
        try:
            compiled = compile(code, SOLUTION_FILENAME, "exec")
            with contextlib.redirect_stdout(buf):
                exec(compiled, ns)
            fn = ns.get("solution")
            if not callable(fn):
                self.load_error = "Your code must define a function named `solution`."
            else:
                self.fn = fn
        except SyntaxError as e:
            self.load_error = "".join(traceback.format_exception_only(type(e), e)).rstrip()
        except BaseException as e:  # noqa: BLE001
            self.load_error = _format_user_error(e)
        self.load_stdout = buf.getvalue()[:MAX_STDOUT]

    def build_args(self, raw_args):
        args = decode(raw_args)
        if self.array_args:
            import numpy as np
            for i, name in enumerate(self.params):
                if name in self.array_args and i < len(args):
                    args[i] = np.asarray(args[i], dtype=self.array_args[name])
        return args

    def run(self, raw_args, expected):
        """Run one test. Returns a JSON-compatible dict."""
        if self.fn is None:
            return {"status": "error", "error": self.load_error or "code not loaded", "stdout": self.load_stdout}
        buf = io.StringIO()
        result = {"status": "error", "stdout": ""}
        try:
            args = self.build_args(raw_args)
            with contextlib.redirect_stdout(buf):
                value = self.fn(*args)
            try:
                actual = to_json_value(value)
            except (TypeError, ValueError) as e:
                result.update(status="error", error=f"Could not convert return value: {e}")
            else:
                ok, msg = compare(expected, actual, self.tol)
                result.update(status="pass" if ok else "fail", actual=actual)
                if msg:
                    result["message"] = msg
        except BaseException as e:  # noqa: BLE001
            result.update(status="error", error=_format_user_error(e))
        out = buf.getvalue()
        if len(out) > MAX_STDOUT:
            out = out[:MAX_STDOUT] + "\n… (output truncated)"
        result["stdout"] = out
        return result

    # JSON-string wrappers for the Pyodide worker (avoids proxy conversions)
    def run_json(self, args_json, expected_json):
        return json.dumps(self.run(json.loads(args_json), json.loads(expected_json)))

    def load_json(self):
        return json.dumps({"error": self.load_error, "stdout": self.load_stdout})


def new_session_json(code, problem_json):
    return Session(code, json.loads(problem_json))


# --------------------------------------------------------------------------- #
# CLI: python py/harness.py PROBLEM.json SOLUTION.py
# --------------------------------------------------------------------------- #

def run_all(problem, code):
    s = Session(code, problem)
    results = []
    for kind in ("examples", "public_tests", "hidden_tests"):
        for i, t in enumerate(problem.get(kind, [])):
            r = s.run(t["args"], t["expected"])
            r.update(kind=kind, index=i)
            results.append(r)
    return results


def main(argv):
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    with open(argv[1], encoding="utf-8") as f:
        problem = json.load(f)
    with open(argv[2], encoding="utf-8") as f:
        code = f.read()
    print(json.dumps(run_all(problem, code)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
