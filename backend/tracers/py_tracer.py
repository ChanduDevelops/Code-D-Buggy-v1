#!/usr/bin/env python3
"""
Code-D-Buggy Native Python 3 Execution Tracer
Reads Memory, TLE, and CPU limits from sandbox_limits.py.
"""

import io
import json
import sys
import time
import types
import traceback

from sandbox_limits import (
    HARD_MAX_STEPS,
    MAX_HEAP_OBJECTS,
    MEMORY_NATIVE_AS_MB,
    TLE_EXEC_SEC,
    apply_posix_limits,
)

MAX_COLLECTION_PREVIEW = 100
MAX_RECURSION_DEPTH = 100
USER_FILENAME = "<user_code>"


def run_trace(code: str, stdin_text: str, max_steps: int) -> dict:
    max_cap = max(10, min(int(max_steps or HARD_MAX_STEPS), HARD_MAX_STEPS))

    try:
        compiled = compile(code, USER_FILENAME, "exec")
    except SyntaxError as e:
        return {
            "syntaxError": {
                "message": f"{e.__class__.__name__}: {e.msg}",
                "line": e.lineno or 1,
                "allErrors": [{"line": e.lineno or 1, "message": f"{e.__class__.__name__}: {e.msg}"}],
            },
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": 0,
            "exceptionInfo": None,
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {
                "engine": "CPython sys.settrace",
                "version": f"Python {sys.version.split()[0]}",
                "mode": "native-tracer",
            },
        }

    # Apply CPU & virtual memory caps right before executing user code
    apply_posix_limits(use_native_as=True)

    steps = []
    line_exec_counts = {}
    last_executed_line = 0
    truncated_at_limit = False
    limit_error_type = None
    exception_info = None

    py_id_to_heap_id = {}
    next_heap_id = 1
    frame_obj_to_id = {}
    next_frame_num = 1

    stdout_buf = io.StringIO()
    stdin_buf = io.StringIO(stdin_text or "")

    class ResourceLimitExceeded(BaseException):
        def __init__(self, limit_type: str, py_type: str, msg: str, line: int):
            self.limit_type = limit_type
            self.py_type = py_type
            self.msg = msg
            self.line = line
            super().__init__(f"{py_type}: {msg}")

    def get_heap_id(obj) -> int:
        nonlocal next_heap_id
        oid = id(obj)
        if oid not in py_id_to_heap_id:
            if next_heap_id > MAX_HEAP_OBJECTS:
                raise ResourceLimitExceeded(
                    "MLE",
                    "MemoryLimitExceeded",
                    f"Heap allocation exceeded {MAX_HEAP_OBJECTS:,} objects limit (MLE).",
                    last_executed_line or 1,
                )
            py_id_to_heap_id[oid] = next_heap_id
            next_heap_id += 1
        return py_id_to_heap_id[oid]

    def get_frame_id(frame) -> str:
        nonlocal next_frame_num
        if frame.f_code.co_name == "<module>":
            return "global"
        fid = id(frame)
        if fid not in frame_obj_to_id:
            frame_obj_to_id[fid] = f"f{next_frame_num}"
            next_frame_num += 1
        return frame_obj_to_id[fid]

    def is_primitive(val) -> bool:
        return val is None or isinstance(val, (bool, int, float, str, bytes, complex))

    def serialize_primitive(val) -> dict:
        if val is None:
            return {"kind": "none", "val": "None"}
        if isinstance(val, bool):
            return {"kind": "bool", "val": "True" if val else "False"}
        if isinstance(val, (int, float, complex)):
            return {"kind": "num", "val": repr(val)}
        if isinstance(val, str):
            return {"kind": "str", "val": val[:300] + ("…" if len(val) > 300 else "")}
        if isinstance(val, bytes):
            s = repr(val)
            return {"kind": "str", "val": s[:300] + ("…" if len(s) > 300 else "")}
        return {"kind": "str", "val": repr(val)[:200]}

    def build_snapshot(cur_frame, line: int, prev_line: int, event_name: str, return_arg=None, exc_msg=None) -> dict:
        user_frames = []
        f = cur_frame
        while f is not None:
            if f.f_code.co_filename == USER_FILENAME:
                user_frames.append(f)
            f = f.f_back
        user_frames.reverse()

        snap_heap = {}
        heap_order = []
        seen_ids = set()

        def serialize_val(val, depth=0) -> dict:
            if is_primitive(val):
                return serialize_primitive(val)
            if depth > 12:
                return {"kind": "str", "val": repr(val)[:80]}
            if isinstance(val, (types.BuiltinFunctionType, types.BuiltinMethodType)):
                return {"kind": "func", "val": f"<built-in {getattr(val, '__name__', 'fn')}>"}

            hid = get_heap_id(val)
            if hid not in seen_ids:
                seen_ids.add(hid)
                heap_order.append(hid)
                snap_heap[str(hid)] = serialize_heap_obj(val, hid, depth + 1)
            return {"kind": "ref", "id": hid}

        def serialize_heap_obj(obj, hid: int, depth: int) -> dict:
            if isinstance(obj, list):
                els = [serialize_val(x, depth) for x in obj[:MAX_COLLECTION_PREVIEW]]
                return {"id": hid, "type": "list", "subType": None, "elements": els}
            if isinstance(obj, tuple):
                els = [serialize_val(x, depth) for x in obj[:MAX_COLLECTION_PREVIEW]]
                return {"id": hid, "type": "tuple", "subType": None, "elements": els}
            if isinstance(obj, (set, frozenset)):
                els = [serialize_val(x, depth) for x in list(obj)[:MAX_COLLECTION_PREVIEW]]
                return {
                    "id": hid,
                    "type": "set",
                    "subType": "frozenset" if isinstance(obj, frozenset) else None,
                    "elements": els,
                }
            if isinstance(obj, dict):
                entries = []
                for idx, (k, v) in enumerate(obj.items()):
                    if idx >= MAX_COLLECTION_PREVIEW:
                        break
                    entries.append({"key": serialize_val(k, depth), "val": serialize_val(v, depth)})
                sub = type(obj).__name__ if type(obj) is not dict else None
                return {"id": hid, "type": "dict", "subType": sub, "entries": entries}
            if isinstance(obj, types.ModuleType):
                return {"id": hid, "type": "module", "name": obj.__name__}
            if isinstance(obj, types.FunctionType):
                code_obj = obj.__code__
                params = list(code_obj.co_varnames[: code_obj.co_argcount])
                sig = f"{obj.__name__}({', '.join(params)})"
                return {
                    "id": hid,
                    "type": "function",
                    "name": obj.__name__,
                    "signature": sig,
                    "parentFrameId": None,
                    "defLine": code_obj.co_firstlineno,
                }
            if isinstance(obj, type):
                methods = []
                for k, v in obj.__dict__.items():
                    if k.startswith("_"):
                        continue
                    if isinstance(v, types.FunctionType):
                        co = v.__code__
                        ps = [p for p in co.co_varnames[: co.co_argcount] if p != "self"]
                        methods.append({"name": k, "sig": f"{k}({', '.join(ps)})"})
                return {"id": hid, "type": "class", "name": obj.__name__, "methods": methods[:6]}

            cls_name = type(obj).__name__
            if hasattr(obj, "__dict__"):
                attrs = []
                for k, v in obj.__dict__.items():
                    if k.startswith("__") and k.endswith("__"):
                        continue
                    attrs.append({"key": str(k), "val": serialize_val(v, depth)})
                return {"id": hid, "type": "instance", "className": cls_name, "attrs": attrs}

            if hasattr(obj, "__iter__") and not isinstance(obj, (str, bytes)):
                try:
                    els = [serialize_val(x, depth) for _, x in zip(range(MAX_COLLECTION_PREVIEW), obj)]
                    return {"id": hid, "type": "list", "subType": cls_name, "elements": els}
                except Exception:
                    pass

            return {
                "id": hid,
                "type": "instance",
                "className": cls_name,
                "attrs": [{"key": "value", "val": {"kind": "str", "val": repr(obj)[:200]}}],
            }

        snap_frames = []
        for idx, uf in enumerate(user_frames):
            is_global = uf.f_code.co_name == "<module>"
            is_active = idx == len(user_frames) - 1
            vars_list = []
            for k, v in uf.f_locals.items():
                if k.startswith("__") and k.endswith("__"):
                    continue
                vars_list.append({"name": str(k), "val": serialize_val(v)})

            ret_val = None
            if is_active and event_name == "return":
                ret_val = serialize_val(return_arg)

            snap_frames.append(
                {
                    "frameId": get_frame_id(uf),
                    "funcName": "Global frame" if is_global else uf.f_code.co_name,
                    "parentFrameId": None,
                    "isGlobal": is_global,
                    "isActive": is_active,
                    "isExitedParent": False,
                    "line": uf.f_lineno,
                    "vars": vars_list,
                    "returnVal": ret_val,
                }
            )

        return {
            "step": len(steps),
            "line": line,
            "prevLine": prev_line,
            "event": event_name,
            "frames": snap_frames,
            "heap": snap_heap,
            "heapOrder": heap_order,
            "stdout": stdout_buf.getvalue(),
            "exception": exc_msg,
        }

    t0 = time.perf_counter()

    def trace_fn(frame, event, arg):
        nonlocal last_executed_line
        if frame.f_code.co_filename != USER_FILENAME:
            return None

        if len(steps) >= max_cap:
            raise ResourceLimitExceeded(
                "TLE",
                "TimeLimitExceeded",
                f"Execution exceeded {max_cap:,} steps limit (TLE) — stopped to prevent hang.",
                frame.f_lineno,
            )
        if (len(steps) & 31) == 0 and (time.perf_counter() - t0) > TLE_EXEC_SEC:
            raise ResourceLimitExceeded(
                "TLE",
                "TimeLimitExceeded",
                f"Execution exceeded {TLE_EXEC_SEC:.1f}s user-code execution limit (TLE).",
                frame.f_lineno,
            )

        if event == "call":
            if frame.f_code.co_name != "<module>":
                snap = build_snapshot(frame, frame.f_lineno, last_executed_line, "call")
                steps.append(snap)
                line_exec_counts[frame.f_lineno] = line_exec_counts.get(frame.f_lineno, 0) + 1
                last_executed_line = frame.f_lineno
            return trace_fn
        elif event == "line":
            snap = build_snapshot(frame, frame.f_lineno, last_executed_line, "step_line")
            steps.append(snap)
            line_exec_counts[frame.f_lineno] = line_exec_counts.get(frame.f_lineno, 0) + 1
            last_executed_line = frame.f_lineno
            return trace_fn
        elif event == "return":
            if frame.f_code.co_name != "<module>":
                snap = build_snapshot(frame, frame.f_lineno, last_executed_line, "return", return_arg=arg)
                steps.append(snap)
                last_executed_line = frame.f_lineno
            return trace_fn
        elif event == "exception":
            exc_type, exc_val, _ = arg
            if not issubclass(exc_type, (StopIteration, GeneratorExit, ResourceLimitExceeded)):
                msg = f"{exc_type.__name__}: {exc_val}"
                snap = build_snapshot(frame, frame.f_lineno, last_executed_line, "exception", exc_msg=msg)
                steps.append(snap)
                last_executed_line = frame.f_lineno
            return trace_fn
        return trace_fn

    user_globals = {"__name__": "__main__", "__file__": "main.py"}
    orig_stdout, orig_stdin = sys.stdout, sys.stdin
    orig_rec_limit = sys.getrecursionlimit()

    try:
        sys.setrecursionlimit(MAX_RECURSION_DEPTH + 40)
        sys.stdout = stdout_buf
        sys.stdin = stdin_buf
        sys.settrace(trace_fn)
        exec(compiled, user_globals, user_globals)
        sys.settrace(None)

        final_frame_vars = []
        snap_heap = {}
        heap_order = []
        seen_ids = set()

        def final_ser(val, depth=0):
            if is_primitive(val):
                return serialize_primitive(val)
            if depth > 12:
                return {"kind": "str", "val": repr(val)[:80]}
            if isinstance(val, (types.BuiltinFunctionType, types.BuiltinMethodType)):
                return {"kind": "func", "val": f"<built-in {getattr(val, '__name__', 'fn')}>"}
            hid = get_heap_id(val)
            if hid not in seen_ids:
                seen_ids.add(hid)
                heap_order.append(hid)
                if isinstance(val, list):
                    snap_heap[str(hid)] = {"id": hid, "type": "list", "subType": None, "elements": [final_ser(x, depth + 1) for x in val[:MAX_COLLECTION_PREVIEW]]}
                elif isinstance(val, tuple):
                    snap_heap[str(hid)] = {"id": hid, "type": "tuple", "subType": None, "elements": [final_ser(x, depth + 1) for x in val[:MAX_COLLECTION_PREVIEW]]}
                elif isinstance(val, (set, frozenset)):
                    snap_heap[str(hid)] = {"id": hid, "type": "set", "subType": None, "elements": [final_ser(x, depth + 1) for x in list(val)[:MAX_COLLECTION_PREVIEW]]}
                elif isinstance(val, dict):
                    snap_heap[str(hid)] = {"id": hid, "type": "dict", "subType": type(val).__name__ if type(val) is not dict else None, "entries": [{"key": final_ser(k, depth + 1), "val": final_ser(v, depth + 1)} for k, v in list(val.items())[:MAX_COLLECTION_PREVIEW]]}
                elif isinstance(val, types.ModuleType):
                    snap_heap[str(hid)] = {"id": hid, "type": "module", "name": val.__name__}
                elif isinstance(val, types.FunctionType):
                    co = val.__code__
                    ps = list(co.co_varnames[: co.co_argcount])
                    snap_heap[str(hid)] = {"id": hid, "type": "function", "name": val.__name__, "signature": f"{val.__name__}({', '.join(ps)})", "parentFrameId": None, "defLine": co.co_firstlineno}
                elif isinstance(val, type):
                    ms = []
                    for mk, mv in val.__dict__.items():
                        if mk.startswith("_"):
                            continue
                        if isinstance(mv, types.FunctionType):
                            co = mv.__code__
                            ps = [p for p in co.co_varnames[: co.co_argcount] if p != "self"]
                            ms.append({"name": mk, "sig": f"{mk}({', '.join(ps)})"})
                    snap_heap[str(hid)] = {"id": hid, "type": "class", "name": val.__name__, "methods": ms[:6]}
                elif hasattr(val, "__dict__"):
                    attrs = [{"key": str(ak), "val": final_ser(av, depth + 1)} for ak, av in val.__dict__.items() if not (ak.startswith("__") and ak.endswith("__"))]
                    snap_heap[str(hid)] = {"id": hid, "type": "instance", "className": type(val).__name__, "attrs": attrs}
                else:
                    snap_heap[str(hid)] = {"id": hid, "type": "instance", "className": type(val).__name__, "attrs": [{"key": "value", "val": {"kind": "str", "val": repr(val)[:200]}}]}
            return {"kind": "ref", "id": hid}

        for k, v in user_globals.items():
            if k.startswith("__") and k.endswith("__"):
                continue
            final_frame_vars.append({"name": str(k), "val": final_ser(v)})

        steps.append(
            {
                "step": len(steps),
                "line": last_executed_line or 1,
                "prevLine": last_executed_line or 1,
                "event": "finished",
                "frames": [
                    {
                        "frameId": "global",
                        "funcName": "Global frame",
                        "parentFrameId": None,
                        "isGlobal": True,
                        "isActive": True,
                        "isExitedParent": False,
                        "line": last_executed_line or 1,
                        "vars": final_frame_vars,
                        "returnVal": None,
                    }
                ],
                "heap": snap_heap,
                "heapOrder": heap_order,
                "stdout": stdout_buf.getvalue(),
                "exception": None,
            }
        )
    except ResourceLimitExceeded as rle:
        sys.settrace(None)
        truncated_at_limit = True
        limit_error_type = rle.limit_type
        msg = f"{rle.py_type}: {rle.msg}"
        exception_info = {"message": msg, "line": rle.line, "limitType": rle.limit_type}
        last_snap = steps[-1] if steps else None
        steps.append(
            {
                "step": len(steps),
                "line": rle.line,
                "prevLine": last_executed_line,
                "event": "exception",
                "frames": last_snap["frames"] if last_snap else [],
                "heap": last_snap["heap"] if last_snap else {},
                "heapOrder": last_snap["heapOrder"] if last_snap else [],
                "stdout": stdout_buf.getvalue(),
                "exception": msg,
            }
        )
    except RecursionError as re_err:
        sys.settrace(None)
        truncated_at_limit = True
        limit_error_type = "MLE"
        msg = f"RecursionError (MLE): {re_err}"
        exception_info = {"message": msg, "line": last_executed_line or 1, "limitType": "MLE"}
        last_snap = steps[-1] if steps else None
        steps.append(
            {
                "step": len(steps),
                "line": last_executed_line or 1,
                "prevLine": last_executed_line,
                "event": "exception",
                "frames": last_snap["frames"] if last_snap else [],
                "heap": last_snap["heap"] if last_snap else {},
                "heapOrder": last_snap["heapOrder"] if last_snap else [],
                "stdout": stdout_buf.getvalue(),
                "exception": msg,
            }
        )
    except MemoryError:
        sys.settrace(None)
        truncated_at_limit = True
        limit_error_type = "MLE"
        msg = f"MemoryLimitExceeded: Python execution exceeded {MEMORY_NATIVE_AS_MB} MB memory limit (MLE)."
        exception_info = {"message": msg, "line": last_executed_line or 1, "limitType": "MLE"}
    except BaseException as exc:
        sys.settrace(None)
        tb = traceback.extract_tb(exc.__traceback__)
        err_line = last_executed_line or 1
        for frame_sum in reversed(tb):
            if frame_sum.filename == USER_FILENAME:
                err_line = frame_sum.lineno
                break
        msg = f"{exc.__class__.__name__}: {exc}"
        exception_info = {"message": msg, "line": err_line, "limitType": None}
        if not steps or steps[-1]["event"] != "exception":
            last_snap = steps[-1] if steps else None
            steps.append(
                {
                    "step": len(steps),
                    "line": err_line,
                    "prevLine": last_executed_line,
                    "event": "exception",
                    "frames": last_snap["frames"] if last_snap else [],
                    "heap": last_snap["heap"] if last_snap else {},
                    "heapOrder": last_snap["heapOrder"] if last_snap else [],
                    "stdout": stdout_buf.getvalue(),
                    "exception": msg,
                }
            )
    finally:
        sys.settrace(None)
        sys.stdout = orig_stdout
        sys.stdin = orig_stdin
        sys.setrecursionlimit(orig_rec_limit)

    return {
        "syntaxError": None,
        "totalSteps": len(steps),
        "maxSteps": max_cap,
        "truncatedAtLimit": truncated_at_limit,
        "limitErrorType": limit_error_type,
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
        "exceptionInfo": exception_info,
        "lineExecCounts": {str(k): v for k, v in line_exec_counts.items()},
        "steps": steps,
        "runtimeInfo": {
            "engine": "CPython sys.settrace",
            "version": f"Python {sys.version.split()[0]}",
            "mode": "native-tracer",
        },
    }


def main():
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    res = run_trace(
        payload.get("code", ""),
        payload.get("stdin", ""),
        payload.get("maxSteps", HARD_MAX_STEPS),
    )
    sys.stdout.write(json.dumps(res))


if __name__ == "__main__":
    main()