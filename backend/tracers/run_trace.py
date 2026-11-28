#!/usr/bin/env python3
"""
Code-D-Buggy Unified Multi-Language Tracer Dispatcher
Reads centralized Memory, TLE, and CPU limits from sandbox_limits.py.
"""

import json
import os
import re
import shutil
import signal
import subprocess
import sys

from sandbox_limits import (
    ACTIVE_PRESET,
    COMPILE_TIMEOUT_SEC,
    CPU_TIME_SEC,
    HARD_MAX_STEPS,
    MAX_HEAP_OBJECTS,
    MEMORY_HEAP_MB,
    TLE_EXEC_SEC,
)

TRACERS_DIR = os.path.dirname(os.path.abspath(__file__))

FORBIDDEN_REGEX = re.compile(
    r"\b("
    r"ServerSocket|DatagramSocket|HttpServer|AsynchronousServerSocketChannel|"
    r"createServer|Deno\.serve|Bun\.serve|"
    r"TcpListener|UdpClient|HttpListener|WebApplication\.CreateBuilder|"
    r"net\.Listen|net\.ListenPacket|http\.ListenAndServe|http\.Serve|"
    r"TcpListener::bind|UdpSocket::bind|HttpServer::new|"
    r"socketserver|http\.server|uvicorn|gunicorn|flask|fastapi|aiohttp|tornado|"
    r"ProcessBuilder|child_process|subprocess|os\.system|os\.spawn"
    r")\b"
    r"|\b(socket|bind|listen|accept|fork|vfork|execve|execl|execlp|popen)\s*\("
)


def get_version(cmd: list) -> str:
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=3)
        out = (res.stdout or res.stderr or "").strip().splitlines()
        return out[0] if out else "installed"
    except Exception:
        return "installed"


def check_health() -> dict:
    checks = {
        "python": ("python3", ["python3", "--version"]),
        "javascript": ("node", ["node", "--version"]),
        "java": ("javac", ["javac", "-version"]),
        "c": ("gcc", ["gcc", "--version"]),
        "cpp": ("g++", ["g++", "--version"]),
        "csharp": ("dotnet", ["dotnet", "--version"]),
        "go": ("go", ["go", "version"]),
        "rust": ("rustc", ["rustc", "--version"]),
        "gdb": ("gdb", ["gdb", "--version"]),
        "dlv": ("dlv", ["dlv", "version"]),
    }
    runtimes = {}
    for lang, (bin_name, ver_cmd) in checks.items():
        path = shutil.which(bin_name)
        runtimes[lang] = {
            "available": bool(path),
            "version": get_version(ver_cmd) if path else None,
        }
    return {
        "status": "ok",
        "preset": ACTIVE_PRESET,
        "limits": {
            "tleExecSec": TLE_EXEC_SEC,
            "memoryHeapMb": MEMORY_HEAP_MB,
            "cpuTimeSec": CPU_TIME_SEC,
            "maxSteps": HARD_MAX_STEPS,
        },
        "runtimes": runtimes,
    }


def dispatch(language: str, payload: dict) -> str:
    lang = (language or "python").lower()
    code = payload.get("code", "")
    m = FORBIDDEN_REGEX.search(code)
    if m:
        return json.dumps({
            "syntaxError": {
                "message": f"SecurityError: '{m.group(0)}' is blocked. Network servers, sockets, and subprocesses cannot run in the debugger.",
                "line": 1,
                "allErrors": [{"line": 1, "message": "Network servers and subprocesses are disabled."}],
            },
            "totalSteps": 0,
            "maxSteps": HARD_MAX_STEPS,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": 0,
            "exceptionInfo": None,
            "lineExecCounts": {},
            "steps": [],
        })

    payload["maxSteps"] = max(10, min(int(payload.get("maxSteps") or HARD_MAX_STEPS), HARD_MAX_STEPS))
    payload["tleExecMs"] = int(TLE_EXEC_SEC * 1000)
    payload["maxHeapObjects"] = MAX_HEAP_OBJECTS
    payload_str = json.dumps(payload)

    if lang == "python":
        cmd = [sys.executable, os.path.join(TRACERS_DIR, "py_tracer.py")]
    elif lang == "javascript":
        node_bin = shutil.which("node") or "node"
        cmd = [node_bin, f"--max-old-space-size={MEMORY_HEAP_MB}", os.path.join(TRACERS_DIR, "js_tracer.mjs")]
    elif lang == "java":
        cmd = [sys.executable, os.path.join(TRACERS_DIR, "java_tracer.py")]
    elif lang in ("c", "cpp", "rust"):
        cmd = [sys.executable, os.path.join(TRACERS_DIR, "gdb_mi_tracer.py"), lang]
    elif lang == "go":
        cmd = [sys.executable, os.path.join(TRACERS_DIR, "go_tracer.py")]
    elif lang == "csharp":
        cmd = [sys.executable, os.path.join(TRACERS_DIR, "csharp_tracer.py")]
    else:
        return json.dumps({
            "syntaxError": {"message": f"Unsupported language: {language}", "line": 1},
            "totalSteps": 0,
            "maxSteps": HARD_MAX_STEPS,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": 0,
            "exceptionInfo": None,
            "lineExecCounts": {},
            "steps": [],
        })

    overall_timeout = COMPILE_TIMEOUT_SEC + int(TLE_EXEC_SEC) + 10
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        stdout, stderr = proc.communicate(input=payload_str, timeout=overall_timeout)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            proc.kill()
        return json.dumps({
            "syntaxError": {
                "message": f"Startup/Compilation Timed Out ({overall_timeout}s) for {lang.upper()}.",
                "line": 1,
                "allErrors": [{"line": 1, "message": "Compiler or runtime startup timed out."}],
            },
            "totalSteps": 0,
            "maxSteps": HARD_MAX_STEPS,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": 0,
            "exceptionInfo": None,
            "lineExecCounts": {},
            "steps": [],
        })
    finally:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            pass

    if stdout.strip():
        return stdout
    return json.dumps({
        "syntaxError": {"message": stderr.strip() or f"Tracer failed for {lang}", "line": 1},
        "totalSteps": 0,
        "maxSteps": HARD_MAX_STEPS,
        "truncatedAtLimit": False,
        "limitErrorType": None,
        "elapsedMs": 0,
        "exceptionInfo": None,
        "lineExecCounts": {},
        "steps": [],
    })


def main():
    if "--health" in sys.argv:
        sys.stdout.write(json.dumps(check_health()))
        return
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    lang = payload.get("language", "python")
    sys.stdout.write(dispatch(lang, payload))


if __name__ == "__main__":
    main()