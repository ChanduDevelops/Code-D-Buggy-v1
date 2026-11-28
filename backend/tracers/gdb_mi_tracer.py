#!/usr/bin/env python3
"""
Code-D-Buggy Native C / C++ / Rust Execution Tracer
Reads Memory, TLE, and CPU limits from sandbox_limits.py.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

from sandbox_limits import (
    COMPILE_TIMEOUT_SEC,
    HARD_MAX_STEPS,
    MEMORY_NATIVE_AS_MB,
    TLE_EXEC_SEC,
    apply_posix_limits,
)

GDB_PYTHON_DRIVER = r'''
import gdb
import json
import os
import time

MAX_STEPS = int(os.environ.get("CDB_MAX_STEPS", "2000"))
TLE_SEC = float(os.environ.get("CDB_TLE_SEC", "5.0"))
MEM_MB = int(os.environ.get("CDB_MEM_MB", "192"))
USER_FILE = os.environ.get("CDB_USER_FILE", "")
STDOUT_FILE = os.environ.get("CDB_STDOUT_FILE", "")
TRACE_OUT = os.environ.get("CDB_TRACE_OUT", "")
LANG = os.environ.get("CDB_LANG", "c")

steps = []
line_counts = {}
addr_to_heap_id = {}
next_heap_id = 1
last_line = 0

def read_stdout():
    try:
        with open(STDOUT_FILE, "r", encoding="utf-8", errors="replace") as f:
            return f.read()
    except Exception:
        return ""

def get_heap_id(addr_int):
    global next_heap_id
    if addr_int not in addr_to_heap_id:
        addr_to_heap_id[addr_int] = next_heap_id
        next_heap_id += 1
    return addr_to_heap_id[addr_int]

def serialize_gdb_val(val, snap_heap, heap_order, seen_ids, depth=0):
    try:
        t = val.type.strip_typedefs()
        code = t.code
        if depth > 6:
            return {"kind": "str", "val": str(val)[:100]}
        if code == gdb.TYPE_CODE_PTR:
            addr = int(val)
            if addr == 0:
                null_lbl = "nullptr" if LANG == "cpp" else ("None" if LANG == "rust" else "NULL")
                return {"kind": "none", "val": null_lbl}
            target_t = t.target().strip_typedefs()
            if target_t.code == gdb.TYPE_CODE_INT and target_t.sizeof == 1 and "char" in str(target_t):
                try:
                    return {"kind": "str", "val": val.string()[:200]}
                except Exception:
                    pass
            if target_t.code in (gdb.TYPE_CODE_STRUCT, gdb.TYPE_CODE_UNION):
                hid = get_heap_id(addr)
                if hid not in seen_ids and len(seen_ids) < 120:
                    seen_ids.add(hid)
                    heap_order.append(hid)
                    deref = val.dereference()
                    attrs = []
                    for field in target_t.fields():
                        if field.name and not field.artificial:
                            try:
                                fv = deref[field.name]
                                attrs.append({"key": field.name, "val": serialize_gdb_val(fv, snap_heap, heap_order, seen_ids, depth + 1)})
                            except Exception:
                                attrs.append({"key": field.name, "val": {"kind": "str", "val": "<unreadable>"}})
                    snap_heap[str(hid)] = {
                        "id": hid,
                        "type": "instance",
                        "className": target_t.tag or str(target_t),
                        "attrs": attrs,
                    }
                return {"kind": "ref", "id": hid}
            return {"kind": "str", "val": hex(addr)}
        if code == gdb.TYPE_CODE_BOOL:
            return {"kind": "bool", "val": "true" if bool(val) else "false"}
        if code in (gdb.TYPE_CODE_INT, gdb.TYPE_CODE_FLT, gdb.TYPE_CODE_ENUM):
            return {"kind": "num", "val": str(val)}
        if code == gdb.TYPE_CODE_ARRAY:
            hid = get_heap_id(int(val.address)) if val.address else get_heap_id(id(val))
            if hid not in seen_ids and len(seen_ids) < 200:
                seen_ids.add(hid)
                heap_order.append(hid)
                lo, hi = t.range()
                els = []
                for idx in range(lo, min(hi + 1, lo + 64)):
                    els.append(serialize_gdb_val(val[idx], snap_heap, heap_order, seen_ids, depth + 1))
                snap_heap[str(hid)] = {"id": hid, "type": "list", "subType": "array", "elements": els}
            return {"kind": "ref", "id": hid}
        if code == gdb.TYPE_CODE_STRUCT:
            type_name = str(t.tag or t)
            if any(s in type_name for s in ("basic_string", "alloc::string::String", "&str")):
                try:
                    s_val = val.string() if hasattr(val, "string") else str(val).strip('"')
                    return {"kind": "str", "val": s_val[:300]}
                except Exception:
                    pass

            vis = gdb.default_visualizer(val)
            if vis is not None and hasattr(vis, "children"):
                hint = vis.display_hint() if hasattr(vis, "display_hint") else None
                hid = get_heap_id(int(val.address)) if val.address else get_heap_id(id(val))
                if hid not in seen_ids and len(seen_ids) < 200:
                    seen_ids.add(hid)
                    heap_order.append(hid)
                    children = list(vis.children())[:100]
                    if hint == "map":
                        entries = []
                        for i in range(0, len(children) - 1, 2):
                            entries.append({
                                "key": serialize_gdb_val(children[i][1], snap_heap, heap_order, seen_ids, depth + 1),
                                "val": serialize_gdb_val(children[i + 1][1], snap_heap, heap_order, seen_ids, depth + 1),
                            })
                        snap_heap[str(hid)] = {"id": hid, "type": "dict", "subType": type_name.split("<")[0], "entries": entries}
                    else:
                        els = [serialize_gdb_val(c[1], snap_heap, heap_order, seen_ids, depth + 1) for c in children]
                        container_type = "set" if "set" in type_name.lower() else "list"
                        snap_heap[str(hid)] = {"id": hid, "type": container_type, "subType": type_name.split("<")[0], "elements": els}
                return {"kind": "ref", "id": hid}
    except Exception:
        return {"kind": "str", "val": "<optimized out>"}
    return {"kind": "str", "val": str(val)[:100]}

def capture_step(event_name="step_line"):
    global last_line
    frame = gdb.newest_frame()
    user_frames = []
    f = frame
    while f is not None:
        sal = f.find_sal()
        if sal and sal.symtab and os.path.basename(sal.symtab.filename) == os.path.basename(USER_FILE):
            user_frames.append((f, sal.line))
        f = f.older()
    if not user_frames:
        return False
    user_frames.reverse()
    cur_line = user_frames[-1][1]
    snap_heap = {}
    heap_order = []
    seen_ids = set()
    snap_frames = []
    for idx, (uf, ln) in enumerate(user_frames):
        is_active = (idx == len(user_frames) - 1)
        fname = uf.name() or "main"
        is_global = (idx == 0 and fname.endswith("main"))
        vars_list = []
        try:
            block = uf.block()
            seen_names = set()
            while block and not block.is_global:
                for sym in block:
                    if (sym.is_argument or sym.is_variable) and sym.name not in seen_names:
                        if is_global and sym.name in ("argc", "argv", "envp"):
                            continue
                        if sym.is_variable and getattr(sym, "line", 0) > ln:
                            continue
                        seen_names.add(sym.name)
                        try:
                            v = sym.value(uf)
                            vars_list.append({"name": sym.name, "val": serialize_gdb_val(v, snap_heap, heap_order, seen_ids)})
                        except Exception:
                            pass
                block = block.superblock
        except Exception:
            pass
        snap_frames.append({
            "frameId": "global" if is_global else f"f{idx}",
            "funcName": "main (Global)" if is_global else fname,
            "parentFrameId": None,
            "isGlobal": is_global,
            "isActive": is_active,
            "isExitedParent": False,
            "line": ln,
            "vars": vars_list,
            "returnVal": None,
        })
    steps.append({
        "step": len(steps),
        "line": cur_line,
        "prevLine": last_line,
        "event": event_name,
        "frames": snap_frames,
        "heap": snap_heap,
        "heapOrder": heap_order,
        "stdout": read_stdout(),
        "exception": None,
    })
    line_counts[str(cur_line)] = line_counts.get(str(cur_line), 0) + 1
    last_line = cur_line
    return True

gdb.execute("set pagination off")
gdb.execute("set print pretty off")
gdb.execute("set confirm off")
gdb.execute("break main")
stdin_file = os.environ.get("CDB_STDIN_FILE", "/dev/null")
gdb.execute(f"run < {stdin_file} > {STDOUT_FILE} 2>&1")

t0 = time.perf_counter()
truncated = False
while len(steps) < MAX_STEPS and (time.perf_counter() - t0) < TLE_SEC:
    try:
        thread = gdb.selected_thread()
        if not thread or not thread.is_valid():
            break
    except Exception:
        break
    captured = capture_step("step_line")
    try:
        if captured:
            gdb.execute("step", to_string=True)
        else:
            gdb.execute("finish", to_string=True)
    except gdb.error:
        break

if len(steps) >= MAX_STEPS or (time.perf_counter() - t0) >= TLE_SEC:
    truncated = True
elif steps:
    last = steps[-1]
    steps.append({**last, "step": len(steps), "prevLine": last["line"], "event": "finished", "stdout": read_stdout()})

elapsed_ms = int((time.perf_counter() - t0) * 1000)
with open(TRACE_OUT, "w", encoding="utf-8") as out:
    json.dump({"steps": steps, "lineExecCounts": line_counts, "truncated": truncated, "elapsedMs": elapsed_ms, "stdout": read_stdout()}, out)
gdb.execute("quit")
'''


def parse_compiler_errors(stderr_text: str, lang: str) -> list:
    errors = []
    for line in stderr_text.splitlines():
        if lang == "rust":
            m = re.search(r"-->\s+[^:]+:(\d+):\d+", line)
            if m:
                errors.append({"line": int(m.group(1)), "message": line.strip()})
            elif line.startswith("error"):
                if errors:
                    errors[-1]["message"] = line.strip() + " " + errors[-1]["message"]
                else:
                    errors.append({"line": 1, "message": line.strip()})
        else:
            m = re.search(r":(\d+):\d+:\s*(error|fatal error):\s*(.+)", line)
            if m:
                errors.append({"line": int(m.group(1)), "message": f"error: {m.group(3).strip()}"})
    if not errors and stderr_text.strip():
        errors.append({"line": 1, "message": stderr_text.strip()[:500]})
    return errors


def run_native_compiled_trace(lang: str, code: str, stdin_text: str, max_steps: int) -> dict:
    max_cap = max(10, min(int(max_steps or HARD_MAX_STEPS), HARD_MAX_STEPS))
    compiler_map = {
        "c": ("gcc", "main.c", ["-g", "-O0", "-std=c17", "-lm"]),
        "cpp": ("g++", "main.cpp", ["-g", "-O0", "-std=c++20"]),
        "rust": ("rustc", "main.rs", ["-g", "-C", "opt-level=0"]),
    }
    compiler_cmd, src_name, extra_flags = compiler_map[lang]
    compiler_path = shutil.which(compiler_cmd)

    if not compiler_path:
        return {
            "syntaxError": {
                "message": f"Compiler '{compiler_cmd}' is not installed on the backend host.",
                "line": 1,
                "allErrors": [{"line": 1, "message": f"Compiler '{compiler_cmd}' not found in PATH."}],
            },
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": 0,
            "exceptionInfo": None,
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {"engine": f"{compiler_cmd} + GDB", "version": "not installed", "mode": "native-debugger"},
        }

    tmp_dir = tempfile.mkdtemp(prefix=f"cdb-{lang}-")
    try:
        src_path = os.path.join(tmp_dir, src_name)
        bin_path = os.path.join(tmp_dir, "prog")
        with open(src_path, "w", encoding="utf-8") as f:
            f.write(code)

        if lang == "rust":
            cmd = [compiler_path, src_path, "-o", bin_path] + extra_flags
        elif lang == "c":
            cmd = [compiler_path, "-g", "-O0", "-std=c17", src_path, "-o", bin_path, "-lm"]
        else:
            cmd = [compiler_path, "-g", "-O0", "-std=c++20", src_path, "-o", bin_path]

        comp = subprocess.run(cmd, capture_output=True, text=True, timeout=COMPILE_TIMEOUT_SEC, cwd=tmp_dir)
        if comp.returncode != 0:
            errs = parse_compiler_errors(comp.stderr, lang)
            return {
                "syntaxError": {
                    "message": comp.stderr.strip()[:2000],
                    "line": errs[0]["line"] if errs else 1,
                    "allErrors": errs,
                },
                "totalSteps": 0,
                "maxSteps": max_cap,
                "truncatedAtLimit": False,
                "limitErrorType": None,
                "elapsedMs": 0,
                "exceptionInfo": None,
                "lineExecCounts": {},
                "steps": [],
                "runtimeInfo": {"engine": f"{compiler_cmd} + GDB", "version": compiler_cmd, "mode": "native-debugger"},
            }

        gdb_path = shutil.which("rust-gdb" if lang == "rust" else "gdb") or shutil.which("gdb")
        if gdb_path:
            driver_path = os.path.join(tmp_dir, "gdb_driver.py")
            stdin_path = os.path.join(tmp_dir, "stdin.txt")
            stdout_path = os.path.join(tmp_dir, "stdout.txt")
            trace_out_path = os.path.join(tmp_dir, "trace.json")
            with open(driver_path, "w", encoding="utf-8") as f:
                f.write(GDB_PYTHON_DRIVER)
            with open(stdin_path, "w", encoding="utf-8") as f:
                f.write(stdin_text or "")
            open(stdout_path, "w").close()

            env = {
                **os.environ,
                "CDB_MAX_STEPS": str(max_cap),
                "CDB_TLE_SEC": str(TLE_EXEC_SEC),
                "CDB_MEM_MB": str(MEMORY_NATIVE_AS_MB),
                "CDB_USER_FILE": src_path,
                "CDB_STDIN_FILE": stdin_path,
                "CDB_STDOUT_FILE": stdout_path,
                "CDB_TRACE_OUT": trace_out_path,
                "CDB_LANG": lang,
            }
            subprocess.run(
                [gdb_path, "-q", "-batch", "-ex", f"source {driver_path}", bin_path],
                capture_output=True,
                text=True,
                timeout=int(TLE_EXEC_SEC) + 8,
                cwd=tmp_dir,
                env=env,
                preexec_fn=(lambda: apply_posix_limits(use_native_as=True)) if os.name == "posix" else None,
            )
            if os.path.exists(trace_out_path):
                with open(trace_out_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                steps = data.get("steps", [])
                trunc = bool(data.get("truncated"))
                return {
                    "syntaxError": None,
                    "totalSteps": len(steps),
                    "maxSteps": max_cap,
                    "truncatedAtLimit": trunc,
                    "limitErrorType": "TLE" if trunc else None,
                    "elapsedMs": data.get("elapsedMs", 0),
                    "exceptionInfo": {
                        "message": f"TimeLimitExceeded: User code exceeded {max_cap:,} steps or {TLE_EXEC_SEC:.1f}s limit (TLE).",
                        "line": steps[-1]["line"] if steps else 1,
                        "limitType": "TLE",
                    } if trunc else None,
                    "lineExecCounts": data.get("lineExecCounts", {}),
                    "steps": steps,
                    "runtimeInfo": {"engine": f"{compiler_cmd} + GDB ({MEMORY_NATIVE_AS_MB}MB Cap)", "version": compiler_cmd, "mode": "native-debugger"},
                }

        t0 = time.perf_counter()
        run_res = subprocess.run(
            [bin_path],
            input=stdin_text or "",
            capture_output=True,
            text=True,
            timeout=TLE_EXEC_SEC,
            cwd=tmp_dir,
            preexec_fn=(lambda: apply_posix_limits(use_native_as=True)) if os.name == "posix" else None,
        )
        out = run_res.stdout + (f"\n[stderr]\n{run_res.stderr}" if run_res.stderr else "")
        line_num = 1
        for idx, ln in enumerate(code.splitlines(), start=1):
            if "main(" in ln or "fn main" in ln:
                line_num = idx
                break
        step_obj = {
            "step": 0,
            "line": line_num,
            "prevLine": 0,
            "event": "finished" if run_res.returncode == 0 else "exception",
            "frames": [
                {
                    "frameId": "global",
                    "funcName": "main (Global)",
                    "parentFrameId": None,
                    "isGlobal": True,
                    "isActive": True,
                    "isExitedParent": False,
                    "line": line_num,
                    "vars": [{"name": "exit_code", "val": {"kind": "num", "val": str(run_res.returncode)}}],
                    "returnVal": None,
                }
            ],
            "heap": {},
            "heapOrder": [],
            "stdout": out,
            "exception": f"Process exited with code {run_res.returncode}" if run_res.returncode != 0 else None,
        }
        return {
            "syntaxError": None,
            "totalSteps": 1,
            "maxSteps": max_cap,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": int((time.perf_counter() - t0) * 1000),
            "exceptionInfo": {"message": step_obj["exception"], "line": line_num, "limitType": None} if step_obj["exception"] else None,
            "lineExecCounts": {str(line_num): 1},
            "steps": [step_obj],
            "runtimeInfo": {"engine": f"{compiler_cmd} (native run)", "version": compiler_cmd, "mode": "native-debugger"},
        }
    except subprocess.TimeoutExpired:
        return {
            "syntaxError": None,
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": True,
            "limitErrorType": "TLE",
            "elapsedMs": int(TLE_EXEC_SEC * 1000),
            "exceptionInfo": {"message": f"TimeLimitExceeded: Native {lang.upper()} execution exceeded {TLE_EXEC_SEC:.1f}s.", "line": 1, "limitType": "TLE"},
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {"engine": f"{compiler_cmd} + GDB", "version": compiler_cmd, "mode": "native-debugger"},
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    lang = sys.argv[1] if len(sys.argv) > 1 else "c"
    payload = json.loads(sys.stdin.read() or "{}")
    res = run_native_compiled_trace(lang, payload.get("code", ""), payload.get("stdin", ""), payload.get("maxSteps", HARD_MAX_STEPS))
    sys.stdout.write(json.dumps(res))


if __name__ == "__main__":
    main()