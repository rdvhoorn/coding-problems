"""Editor assistance (completions + signature help) via Jedi, run in a separate Pyodide worker.

Jedi does the inference (incl. `x.` on `x: np.ndarray` parameters). NumPy's stubs declare
many functions as callable objects Jedi can't produce signatures/docs for, so we fall back
to runtime introspection: resolve the object and read its docstring, whose first line is
the signature for NumPy builtins (e.g. "zeros(shape, dtype=None, order='C', ...)").

All functions return JSON strings. Lines are 1-based, columns 0-based (Jedi convention).
"""

import builtins
import importlib
import inspect
import json
import re

import jedi

try:
    import numpy
    NAMESPACE = {"np": numpy, "numpy": numpy}
except ImportError:  # numpy failed to load: completions still work for builtins
    NAMESPACE = {}

MAX_ITEMS = 150
MAX_DOC = 2500
_last = []  # completions from the most recent complete() call, for describe()


# --------------------------------------------------------------------------- runtime fallback

def _resolve_full_name(full_name):
    """'numpy.linalg._linalg.norm' -> object, importing the longest module prefix."""
    if not full_name:
        return None
    parts = full_name.split(".")
    for i in range(len(parts), 0, -1):
        try:
            obj = importlib.import_module(".".join(parts[:i]))
        except Exception:  # noqa: BLE001
            continue
        try:
            for attr in parts[i:]:
                obj = getattr(obj, attr)
            return obj
        except AttributeError:
            return None
    if parts[0] == "builtins" or len(parts) == 1:
        return getattr(builtins, parts[-1], None)
    return None


def _resolve_dotted(expr):
    """'np.linalg.norm' -> object, using only attribute access on known names."""
    parts = expr.split(".")
    if parts[0] in NAMESPACE:
        obj = NAMESPACE[parts[0]]
    elif hasattr(builtins, parts[0]):
        obj = getattr(builtins, parts[0])
    else:
        return None
    try:
        for attr in parts[1:]:
            obj = getattr(obj, attr)
    except AttributeError:
        return None
    return obj


_SIG_LINE = re.compile(r"^\s*(?:[A-Za-z_][\w]*\.)*([A-Za-z_]\w*\(.*\))")


def _runtime_signature(obj, name=None):
    if obj is None:
        return ""
    try:
        sig = str(inspect.signature(obj))
        return f"{name or getattr(obj, '__name__', '')}{sig}"
    except (TypeError, ValueError):
        pass
    doc = getattr(obj, "__doc__", None) or ""
    for line in doc.strip().splitlines()[:1]:
        m = _SIG_LINE.match(line)
        if m:
            return m.group(1)
    return ""


def _runtime_doc(obj):
    doc = inspect.getdoc(obj) if obj is not None else ""
    return doc or ""


def _clip(doc):
    return doc if len(doc) <= MAX_DOC else doc[:MAX_DOC] + "\n…"


# --------------------------------------------------------------------------- completions

def complete(code, line, col):
    global _last
    try:
        comps = jedi.Script(code).complete(line, col)
    except Exception:  # noqa: BLE001  (Jedi can fail on half-typed code)
        _last = []
        return "[]"
    _last = comps[:MAX_ITEMS]
    return json.dumps([{"name": c.name, "type": c.type} for c in _last])


def describe(index):
    """Signature + docstring for an item of the last completion list."""
    try:
        c = _last[index]
    except IndexError:
        return json.dumps(None)
    sig, doc = "", ""
    try:
        sigs = c.get_signatures()
        sig = sigs[0].to_string() if sigs else ""
        doc = c.docstring(raw=True) or ""
    except Exception:  # noqa: BLE001
        pass
    if not sig or not doc:
        obj = _resolve_full_name(c.full_name)
        sig = sig or _runtime_signature(obj, c.name)
        doc = doc or _runtime_doc(obj)
    return json.dumps({"signature": sig, "doc": _clip(doc)})


# --------------------------------------------------------------------------- signature help

def _split_params(sig):
    """Top-level parameters of 'name(a, b=(1, 2), *, c=None)' -> ['a', 'b=(1, 2)', 'c=None']."""
    start = sig.find("(")
    if start < 0:
        return []
    depth, cur, out = 0, "", []
    for ch in sig[start + 1:]:
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            if depth == 0:
                break
            depth -= 1
        if ch == "," and depth == 0:
            out.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        out.append(cur.strip())
    return [p for p in out if p not in ("/", "*")]


def _call_context(code, line, col):
    """Find the open call around the cursor: (callee_expr, end_line, end_col, active_param_index)."""
    lines = code.split("\n")
    offset = sum(len(l) + 1 for l in lines[: line - 1]) + col
    text = code[:offset]
    depth, commas = 0, 0
    for i in range(len(text) - 1, -1, -1):
        ch = text[i]
        if ch in ")]}":
            depth += 1
        elif ch in "[{":
            depth -= 1
        elif ch == "(":
            if depth == 0:
                m = re.search(r"([A-Za-z_][\w.]*)\s*$", text[:i])
                if not m:
                    return None
                end = m.end(1)
                before = text[:end]
                end_line = before.count("\n") + 1
                end_col = end - (before.rfind("\n") + 1)
                return m.group(1), end_line, end_col, commas
            depth -= 1
        elif ch == "," and depth == 0:
            commas += 1
        elif ch == "\n" and depth == 0 and i < len(text) - 1 and text[i + 1 :].strip() == "":
            pass
    return None


def signatures(code, line, col):
    try:
        sigs = jedi.Script(code).get_signatures(line, col)
    except Exception:  # noqa: BLE001
        sigs = []
    if sigs:
        s = sigs[0]
        try:
            doc = s.docstring(raw=True) or ""
        except Exception:  # noqa: BLE001
            doc = ""
        label = s.to_string()
        params = [p.to_string() for p in s.params]
        index = s.index
        if not doc:
            doc = _runtime_doc(_resolve_full_name(s.full_name))
        return json.dumps({"label": label, "params": params, "index": index, "doc": _clip(doc)})

    # Fallback: find the callee ourselves and introspect it at runtime.
    ctx = _call_context(code, line, col)
    if not ctx:
        return json.dumps(None)
    expr, end_line, end_col, index = ctx
    obj = _resolve_dotted(expr)
    if obj is None:
        try:
            for d in jedi.Script(code).infer(end_line, max(end_col - 1, 0)):
                obj = _resolve_full_name(d.full_name)
                if obj is not None:
                    break
        except Exception:  # noqa: BLE001
            obj = None
    label = _runtime_signature(obj, expr.split(".")[-1])
    if not label:
        return json.dumps(None)
    return json.dumps({"label": label, "params": _split_params(label), "index": index,
                       "doc": _clip(_runtime_doc(obj))})
