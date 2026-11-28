#!/usr/bin/env python3
"""
Code-D-Buggy Native Java Execution Tracer Driver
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
    MEMORY_HEAP_MB,
    TLE_EXEC_SEC,
    apply_posix_limits,
)


def detect_public_class(code: str) -> str:
    m = re.search(r"\bpublic\s+class\s+([A-Za-z_][A-Za-z0-9_]*)", code)
    if m:
        return m.group(1)
    m2 = re.search(r"\bclass\s+([A-Za-z_][A-Za-z0-9_]*)", code)
    return m2.group(1) if m2 else "Main"


def parse_javac_errors(stderr_text: str) -> list:
    errors = []
    for line in stderr_text.splitlines():
        m = re.search(r"\.java:(\d+):\s*error:\s*(.+)", line)
        if m:
            errors.append({"line": int(m.group(1)), "message": f"error: {m.group(2).strip()}"})
    if not errors and stderr_text.strip():
        errors.append({"line": 1, "message": stderr_text.strip()[:500]})
    return errors


def run_java_trace(code: str, stdin_text: str, max_steps: int) -> dict:
    max_cap = max(10, min(int(max_steps or HARD_MAX_STEPS), HARD_MAX_STEPS))
    javac_path = shutil.which("javac")
    java_path = shutil.which("java")

    if not javac_path or not java_path:
        return {
            "syntaxError": {
                "message": "JDK compiler ('javac') is not installed on the backend host.",
                "line": 1,
                "allErrors": [{"line": 1, "message": "JDK ('javac') not found in PATH."}],
            },
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": 0,
            "exceptionInfo": None,
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {"engine": "OpenJDK javac + JDI", "version": "not installed", "mode": "native-debugger"},
        }

    tmp_dir = tempfile.mkdtemp(prefix="cdb-java-")
    try:
        main_class = detect_public_class(code)
        src_path = os.path.join(tmp_dir, f"{main_class}.java")
        with open(src_path, "w", encoding="utf-8") as f:
            f.write(code)

        comp = subprocess.run(
            [javac_path, "-g", "-encoding", "UTF-8", src_path],
            capture_output=True,
            text=True,
            timeout=COMPILE_TIMEOUT_SEC,
            cwd=tmp_dir,
        )
        if comp.returncode != 0:
            errs = parse_javac_errors(comp.stderr)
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
                "runtimeInfo": {"engine": "OpenJDK javac + JDI", "version": "javac", "mode": "native-debugger"},
            }

        tracer_src = os.path.join(os.path.dirname(os.path.abspath(__file__)), "JavaJdiTracer.java")
        jdi_cache_dir = os.path.join(tempfile.gettempdir(), "cdb-jdi-tracer-classes-v2")
        os.makedirs(jdi_cache_dir, exist_ok=True)
        jdi_class_file = os.path.join(jdi_cache_dir, "JavaJdiTracer.class")
        if os.path.exists(tracer_src) and (
            not os.path.exists(jdi_class_file) or os.path.getmtime(tracer_src) > os.path.getmtime(jdi_class_file)
        ):
            subprocess.run([javac_path, "-d", jdi_cache_dir, tracer_src], capture_output=True, timeout=COMPILE_TIMEOUT_SEC)

        t0 = time.perf_counter()
        if os.path.exists(jdi_class_file):
            stdin_path = os.path.join(tmp_dir, "stdin.txt")
            out_json_path = os.path.join(tmp_dir, "trace.json")
            with open(stdin_path, "w", encoding="utf-8") as f:
                f.write(stdin_text or "")
            jdi_run = subprocess.run(
                [
                    java_path,
                    f"-Xmx{MEMORY_HEAP_MB}m",
                    "-XX:+UseSerialGC",
                    "-cp",
                    jdi_cache_dir,
                    "JavaJdiTracer",
                    tmp_dir,
                    main_class,
                    str(max_cap),
                    stdin_path,
                    out_json_path,
                ],
                capture_output=True,
                text=True,
                timeout=int(TLE_EXEC_SEC) + 8,
                preexec_fn=(lambda: apply_posix_limits(use_native_as=False)) if os.name == "posix" else None,
            )
            if jdi_run.returncode == 0 and os.path.exists(out_json_path):
                with open(out_json_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                steps = data.get("steps", [])
                if steps and not data.get("truncated"):
                    last = steps[-1]
                    steps.append({**last, "step": len(steps), "prevLine": last["line"], "event": "finished", "stdout": data.get("stdout", last.get("stdout", ""))})
                exec_ms = data.get("elapsedMs", int((time.perf_counter() - t0) * 1000))
                trunc = bool(data.get("truncated"))
                return {
                    "syntaxError": None,
                    "totalSteps": len(steps),
                    "maxSteps": max_cap,
                    "truncatedAtLimit": trunc,
                    "limitErrorType": "TLE" if trunc else None,
                    "elapsedMs": exec_ms,
                    "exceptionInfo": {
                        "message": f"TimeLimitExceeded: User code execution exceeded {max_cap:,} steps or {TLE_EXEC_SEC:.1f}s limit (TLE).",
                        "line": steps[-1]["line"] if steps else 1,
                        "limitType": "TLE",
                    } if trunc else None,
                    "lineExecCounts": data.get("lineExecCounts", {}),
                    "steps": steps,
                    "runtimeInfo": {"engine": f"OpenJDK JDI ({MEMORY_HEAP_MB}MB Cap)", "version": "JDK JDI", "mode": "native-debugger"},
                }

        run_res = subprocess.run(
            [java_path, f"-Xmx{MEMORY_HEAP_MB}m", "-XX:+UseSerialGC", "-cp", tmp_dir, main_class],
            input=stdin_text or "",
            capture_output=True,
            text=True,
            timeout=TLE_EXEC_SEC,
            preexec_fn=(lambda: apply_posix_limits(use_native_as=False)) if os.name == "posix" else None,
        )
        out = run_res.stdout + (f"\n[stderr]\n{run_res.stderr}" if run_res.stderr else "")
        step_obj = {
            "step": 0,
            "line": 1,
            "prevLine": 0,
            "event": "finished" if run_res.returncode == 0 else "exception",
            "frames": [{
                "frameId": "global",
                "funcName": "main (Global)",
                "parentFrameId": None,
                "isGlobal": True,
                "isActive": True,
                "isExitedParent": False,
                "line": 1,
                "vars": [{"name": "exit_code", "val": {"kind": "num", "val": str(run_res.returncode)}}],
                "returnVal": None,
            }],
            "heap": {},
            "heapOrder": [],
            "stdout": out,
            "exception": run_res.stderr.strip() if run_res.returncode != 0 else None,
        }
        return {
            "syntaxError": None,
            "totalSteps": 1,
            "maxSteps": max_cap,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": int((time.perf_counter() - t0) * 1000),
            "exceptionInfo": {"message": step_obj["exception"], "line": 1, "limitType": None} if step_obj["exception"] else None,
            "lineExecCounts": {"1": 1},
            "steps": [step_obj],
            "runtimeInfo": {"engine": "OpenJDK native run", "version": "java", "mode": "native-debugger"},
        }
    except subprocess.TimeoutExpired:
        return {
            "syntaxError": None,
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": True,
            "limitErrorType": "TLE",
            "elapsedMs": int(TLE_EXEC_SEC * 1000),
            "exceptionInfo": {"message": f"TimeLimitExceeded: Java execution exceeded {TLE_EXEC_SEC:.1f}s limit.", "line": 1, "limitType": "TLE"},
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {"engine": "OpenJDK javac + JDI", "version": "JDK", "mode": "native-debugger"},
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    payload = json.loads(sys.stdin.read() or "{}")
    res = run_java_trace(payload.get("code", ""), payload.get("stdin", ""), payload.get("maxSteps", HARD_MAX_STEPS))
    sys.stdout.write(json.dumps(res))


if __name__ == "__main__":
    main()