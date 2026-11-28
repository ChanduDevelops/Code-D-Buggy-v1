#!/usr/bin/env python3
"""
Code-D-Buggy Native Go (Golang) Execution Tracer
Reads Memory, TLE, and CPU limits from sandbox_limits.py.
"""

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

from sandbox_limits import (
    COMPILE_TIMEOUT_SEC,
    HARD_MAX_STEPS,
    MEMORY_HEAP_MB,
    TLE_EXEC_SEC,
    apply_posix_limits,
)


def parse_go_errors(stderr_text: str) -> list:
    errors = []
    for line in stderr_text.splitlines():
        m = re.search(r"main\.go:(\d+)(?::\d+)?:\s*(.+)", line)
        if m:
            errors.append({"line": int(m.group(1)), "message": f"error: {m.group(2).strip()}"})
    if not errors and stderr_text.strip():
        errors.append({"line": 1, "message": stderr_text.strip()[:500]})
    return errors


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class DelveRpcClient:
    def __init__(self, host: str, port: int):
        self.sock = socket.create_connection((host, port), timeout=5.0)
        self.file = self.sock.makefile("r", encoding="utf-8")
        self.req_id = 1

    def call(self, method: str, params: dict):
        rid = self.req_id
        self.req_id += 1
        req = json.dumps({"id": rid, "method": f"RPCServer.{method}", "params": [params]}) + "\n"
        self.sock.sendall(req.encode("utf-8"))
        line = self.file.readline()
        if not line:
            raise RuntimeError("Delve closed connection")
        resp = json.loads(line)
        if resp.get("error"):
            raise RuntimeError(str(resp["error"]))
        return resp.get("result")

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


def serialize_dlv_var(v: dict, snap_heap: dict, heap_order: list, seen_ids: set, addr_map: dict, next_hid: list, depth=0) -> dict:
    if not v or depth > 6:
        return {"kind": "str", "val": str(v.get("value", "")) if isinstance(v, dict) else ""}
    kind = v.get("kind", 0)
    val_str = v.get("value", "")
    vtype = v.get("type", "")
    addr = v.get("addr", 0)
    children = v.get("children") or []

    def get_hid(a):
        key = a if a else id(v)
        if key not in addr_map:
            addr_map[key] = next_hid[0]
            next_hid[0] += 1
        return addr_map[key]

    if kind == 1:
        return {"kind": "bool", "val": val_str or "false"}
    if 2 <= kind <= 14:
        return {"kind": "num", "val": val_str or "0"}
    if kind == 24:
        return {"kind": "str", "val": val_str[:300]}
    if kind == 22:
        if not children or (children[0].get("addr", 0) == 0 and not children[0].get("value")):
            return {"kind": "none", "val": "nil"}
        return serialize_dlv_var(children[0], snap_heap, heap_order, seen_ids, addr_map, next_hid, depth + 1)
    if kind in (17, 23):
        hid = get_hid(addr)
        if hid not in seen_ids:
            seen_ids.add(hid)
            heap_order.append(hid)
            els = [serialize_dlv_var(c, snap_heap, heap_order, seen_ids, addr_map, next_hid, depth + 1) for c in children[:100]]
            snap_heap[str(hid)] = {"id": hid, "type": "list", "subType": vtype or "slice", "elements": els}
        return {"kind": "ref", "id": hid}
    if kind == 21:
        hid = get_hid(addr)
        if hid not in seen_ids:
            seen_ids.add(hid)
            heap_order.append(hid)
            entries = []
            for i in range(0, len(children) - 1, 2):
                entries.append({
                    "key": serialize_dlv_var(children[i], snap_heap, heap_order, seen_ids, addr_map, next_hid, depth + 1),
                    "val": serialize_dlv_var(children[i + 1], snap_heap, heap_order, seen_ids, addr_map, next_hid, depth + 1),
                })
            snap_heap[str(hid)] = {"id": hid, "type": "dict", "subType": vtype or "map", "entries": entries}
        return {"kind": "ref", "id": hid}
    if kind == 25:
        hid = get_hid(addr)
        if hid not in seen_ids:
            seen_ids.add(hid)
            heap_order.append(hid)
            attrs = [
                {"key": c.get("name", f"f{i}"), "val": serialize_dlv_var(c, snap_heap, heap_order, seen_ids, addr_map, next_hid, depth + 1)}
                for i, c in enumerate(children)
            ]
            short_type = vtype.split(".")[-1] if vtype else "struct"
            snap_heap[str(hid)] = {"id": hid, "type": "instance", "className": short_type, "attrs": attrs}
        return {"kind": "ref", "id": hid}
    return {"kind": "str", "val": val_str or vtype or "nil"}


def run_go_trace(code: str, stdin_text: str, max_steps: int) -> dict:
    max_cap = max(10, min(int(max_steps or HARD_MAX_STEPS), HARD_MAX_STEPS))
    go_path = shutil.which("go")

    if not go_path:
        return {
            "syntaxError": {
                "message": "Go toolchain ('go') is not installed on the backend host.",
                "line": 1,
                "allErrors": [{"line": 1, "message": "Go compiler ('go') not found in PATH."}],
            },
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": 0,
            "exceptionInfo": None,
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {"engine": "Go + Delve", "version": "not installed", "mode": "native-debugger"},
        }

    tmp_dir = tempfile.mkdtemp(prefix="cdb-go-")
    try:
        src_path = os.path.join(tmp_dir, "main.go")
        bin_path = os.path.join(tmp_dir, "prog")
        with open(os.path.join(tmp_dir, "go.mod"), "w", encoding="utf-8") as f:
            f.write("module codedbuggy\n\ngo 1.21\n")
        with open(src_path, "w", encoding="utf-8") as f:
            f.write(code)

        go_env = {**os.environ, "GOMEMLIMIT": f"{MEMORY_HEAP_MB}MiB", "GOGC": "50"}

        comp = subprocess.run(
            [go_path, "build", "-gcflags=all=-N -l", "-o", bin_path, src_path],
            capture_output=True,
            text=True,
            timeout=COMPILE_TIMEOUT_SEC,
            cwd=tmp_dir,
            env=go_env,
        )
        if comp.returncode != 0:
            errs = parse_go_errors(comp.stderr)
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
                "runtimeInfo": {"engine": "Go + Delve", "version": "go", "mode": "native-debugger"},
            }

        dlv_path = shutil.which("dlv")
        if dlv_path:
            port = find_free_port()
            stdout_path = os.path.join(tmp_dir, "stdout.txt")
            stdin_path = os.path.join(tmp_dir, "stdin.txt")
            with open(stdin_path, "w", encoding="utf-8") as f:
                f.write(stdin_text or "")
            stdout_f = open(stdout_path, "w+", encoding="utf-8")
            stdin_f = open(stdin_path, "r", encoding="utf-8")
            dlv_proc = subprocess.Popen(
                [dlv_path, "exec", bin_path, "--headless", f"--listen=127.0.0.1:{port}", "--api-version=2", "--accept-multiclient"],
                stdin=stdin_f,
                stdout=stdout_f,
                stderr=subprocess.DEVNULL,
                cwd=tmp_dir,
                env=go_env,
                preexec_fn=(lambda: apply_posix_limits(use_native_as=False)) if os.name == "posix" else None,
            )
            steps = []
            line_counts = {}
            addr_map = {}
            next_hid = [1]
            last_line = 0
            truncated = False
            exec_start = None
            try:
                client = None
                for _ in range(40):
                    try:
                        client = DelveRpcClient("127.0.0.1", port)
                        break
                    except Exception:
                        time.sleep(0.1)
                if client:
                    client.call("CreateBreakpoint", {"Breakpoint": {"functionName": "main.main"}})
                    state_res = client.call("Command", {"name": "continue"})
                    exec_start = time.perf_counter()
                    load_cfg = {
                        "FollowPointers": True,
                        "MaxVariableRecurse": 4,
                        "MaxStringLen": 200,
                        "MaxArrayValues": 64,
                        "MaxStructFields": -1,
                    }
                    while len(steps) < max_cap and (time.perf_counter() - exec_start) < TLE_EXEC_SEC:
                        st = (state_res or {}).get("State", {})
                        if st.get("exited"):
                            break
                        cur_thread = st.get("currentThread") or {}
                        cur_file = cur_thread.get("file", "")
                        cur_line = cur_thread.get("line", 0)
                        if os.path.basename(cur_file) == "main.go" and cur_line > 0:
                            stk = client.call("Stacktrace", {"Id": -1, "Depth": 32, "Full": True, "Cfg": load_cfg}) or {}
                            raw_frames = [lf for lf in (stk.get("Locations") or []) if os.path.basename(lf.get("file", "")) == "main.go"]
                            raw_frames.reverse()
                            snap_heap = {}
                            heap_order = []
                            seen_ids = set()
                            snap_frames = []
                            for idx, lf in enumerate(raw_frames):
                                fn_name = (lf.get("function") or {}).get("name", "main.main").split(".")[-1]
                                is_global = idx == 0 and fn_name == "main"
                                is_active = idx == len(raw_frames) - 1
                                vars_list = []
                                for v in (lf.get("Arguments") or []) + (lf.get("Locals") or []):
                                    vars_list.append({
                                        "name": v.get("name", "_"),
                                        "val": serialize_dlv_var(v, snap_heap, heap_order, seen_ids, addr_map, next_hid),
                                    })
                                snap_frames.append({
                                    "frameId": "global" if is_global else f"f{idx}",
                                    "funcName": "main (Global)" if is_global else fn_name,
                                    "parentFrameId": None,
                                    "isGlobal": is_global,
                                    "isActive": is_active,
                                    "isExitedParent": False,
                                    "line": lf.get("line", cur_line),
                                    "vars": vars_list,
                                    "returnVal": None,
                                })
                            stdout_f.flush()
                            with open(stdout_path, "r", encoding="utf-8", errors="replace") as rf:
                                out_now = rf.read()
                            steps.append({
                                "step": len(steps),
                                "line": cur_line,
                                "prevLine": last_line,
                                "event": "step_line",
                                "frames": snap_frames,
                                "heap": snap_heap,
                                "heapOrder": heap_order,
                                "stdout": out_now,
                                "exception": None,
                            })
                            line_counts[str(cur_line)] = line_counts.get(str(cur_line), 0) + 1
                            last_line = cur_line
                            state_res = client.call("Command", {"name": "step"})
                        else:
                            state_res = client.call("Command", {"name": "stepOut"})
                    if len(steps) >= max_cap or (exec_start and (time.perf_counter() - exec_start) >= TLE_EXEC_SEC):
                        truncated = True
                    elif steps:
                        stdout_f.flush()
                        with open(stdout_path, "r", encoding="utf-8", errors="replace") as rf:
                            out_now = rf.read()
                        last = steps[-1]
                        steps.append({**last, "step": len(steps), "prevLine": last["line"], "event": "finished", "stdout": out_now})
                    client.close()
                    exec_ms = int((time.perf_counter() - exec_start) * 1000) if exec_start else 0
                    return {
                        "syntaxError": None,
                        "totalSteps": len(steps),
                        "maxSteps": max_cap,
                        "truncatedAtLimit": truncated,
                        "limitErrorType": "TLE" if truncated else None,
                        "elapsedMs": exec_ms,
                        "exceptionInfo": {
                            "message": f"TimeLimitExceeded: Go user code exceeded {max_cap:,} steps or {TLE_EXEC_SEC:.1f}s limit (TLE).",
                            "line": steps[-1]["line"] if steps else 1,
                            "limitType": "TLE",
                        } if truncated else None,
                        "lineExecCounts": line_counts,
                        "steps": steps,
                        "runtimeInfo": {"engine": f"Go + Delve ({MEMORY_HEAP_MB}MB Cap)", "version": "go/dlv", "mode": "native-debugger"},
                    }
            finally:
                dlv_proc.kill()
                stdout_f.close()
                stdin_f.close()

        t0 = time.perf_counter()
        run_res = subprocess.run([bin_path], input=stdin_text or "", capture_output=True, text=True, timeout=TLE_EXEC_SEC, cwd=tmp_dir, env=go_env)
        out = run_res.stdout + (f"\n[stderr]\n{run_res.stderr}" if run_res.stderr else "")
        main_line = 1
        for idx, ln in enumerate(code.splitlines(), start=1):
            if "func main(" in ln:
                main_line = idx
                break
        step_obj = {
            "step": 0,
            "line": main_line,
            "prevLine": 0,
            "event": "finished" if run_res.returncode == 0 else "exception",
            "frames": [{
                "frameId": "global",
                "funcName": "main (Global)",
                "parentFrameId": None,
                "isGlobal": True,
                "isActive": True,
                "isExitedParent": False,
                "line": main_line,
                "vars": [{"name": "exit_code", "val": {"kind": "num", "val": str(run_res.returncode)}}],
                "returnVal": None,
            }],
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
            "exceptionInfo": {"message": step_obj["exception"], "line": main_line, "limitType": None} if step_obj["exception"] else None,
            "lineExecCounts": {str(main_line): 1},
            "steps": [step_obj],
            "runtimeInfo": {"engine": "Go native binary", "version": "go", "mode": "native-debugger"},
        }
    except subprocess.TimeoutExpired:
        return {
            "syntaxError": None,
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": True,
            "limitErrorType": "TLE",
            "elapsedMs": int(TLE_EXEC_SEC * 1000),
            "exceptionInfo": {"message": f"TimeLimitExceeded: Go execution exceeded {TLE_EXEC_SEC:.1f}s.", "line": 1, "limitType": "TLE"},
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {"engine": "Go + Delve", "version": "go", "mode": "native-debugger"},
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    payload = json.loads(sys.stdin.read() or "{}")
    res = run_go_trace(payload.get("code", ""), payload.get("stdin", ""), payload.get("maxSteps", HARD_MAX_STEPS))
    sys.stdout.write(json.dumps(res))


if __name__ == "__main__":
    main()