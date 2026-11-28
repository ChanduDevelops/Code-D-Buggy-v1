#!/usr/bin/env python3
"""
Code-D-Buggy Native C# (.NET) Execution Tracer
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
    dotnet_heap_hex,
)

CSPROJ_TEMPLATE = """<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net8.0</TargetFramework>
    <RollForward>LatestMajor</RollForward>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>disable</Nullable>
    <ServerGarbageCollection>false</ServerGarbageCollection>
  </PropertyGroup>
</Project>
"""


def parse_dotnet_errors(output: str) -> list:
    errors = []
    for line in output.splitlines():
        m = re.search(r"Program\.cs\((\d+),\d+\):\s*error\s+[A-Z0-9]+:\s*(.+)", line)
        if m:
            errors.append({"line": int(m.group(1)), "message": f"error: {m.group(2).strip()}"})
    if not errors and output.strip():
        errors.append({"line": 1, "message": output.strip()[:500]})
    return errors


def run_csharp_trace(code: str, stdin_text: str, max_steps: int) -> dict:
    max_cap = max(10, min(int(max_steps or HARD_MAX_STEPS), HARD_MAX_STEPS))
    dotnet_path = shutil.which("dotnet")

    if not dotnet_path:
        return {
            "syntaxError": {
                "message": ".NET SDK ('dotnet') is not installed on the backend host.",
                "line": 1,
                "allErrors": [{"line": 1, "message": ".NET SDK ('dotnet') not found in PATH."}],
            },
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": 0,
            "exceptionInfo": None,
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {"engine": ".NET SDK", "version": "not installed", "mode": "native-instrumented"},
        }

    tmp_dir = tempfile.mkdtemp(prefix="cdb-cs-")
    try:
        with open(os.path.join(tmp_dir, "App.csproj"), "w", encoding="utf-8") as f:
            f.write(CSPROJ_TEMPLATE)
        with open(os.path.join(tmp_dir, "Program.cs"), "w", encoding="utf-8") as f:
            f.write(code)

        dotnet_env = {
            **os.environ,
            "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
            "DOTNET_NOLOGO": "1",
            "DOTNET_GCHeapHardLimit": dotnet_heap_hex(),
            "DOTNET_TieredCompilation": "0",
            "DOTNET_gcServer": "0",
        }

        build = subprocess.run(
            [dotnet_path, "build", "--nologo", "-v", "q"],
            capture_output=True,
            text=True,
            timeout=COMPILE_TIMEOUT_SEC,
            cwd=tmp_dir,
            env=dotnet_env,
        )
        if build.returncode != 0:
            combined = build.stdout + "\n" + build.stderr
            errs = parse_dotnet_errors(combined)
            return {
                "syntaxError": {
                    "message": combined.strip()[:2000],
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
                "runtimeInfo": {"engine": ".NET 8 SDK", "version": "dotnet", "mode": "native-instrumented"},
            }

        t0 = time.perf_counter()
        run_res = subprocess.run(
            [dotnet_path, "run", "--no-build", "--nologo"],
            input=stdin_text or "",
            capture_output=True,
            text=True,
            timeout=TLE_EXEC_SEC,
            cwd=tmp_dir,
            env=dotnet_env,
            preexec_fn=(lambda: apply_posix_limits(use_native_as=False)) if os.name == "posix" else None,
        )
        exec_ms = int((time.perf_counter() - t0) * 1000)
        out = run_res.stdout + (f"\n[stderr]\n{run_res.stderr}" if run_res.stderr else "")
        main_line = 1
        for idx, ln in enumerate(code.splitlines(), start=1):
            if "Main(" in ln:
                main_line = idx
                break
        step_obj = {
            "step": 0,
            "line": main_line,
            "prevLine": 0,
            "event": "finished" if run_res.returncode == 0 else "exception",
            "frames": [{
                "frameId": "global",
                "funcName": "Main",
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
            "exception": run_res.stderr.strip() if run_res.returncode != 0 else None,
        }
        return {
            "syntaxError": None,
            "totalSteps": 1,
            "maxSteps": max_cap,
            "truncatedAtLimit": False,
            "limitErrorType": None,
            "elapsedMs": exec_ms,
            "exceptionInfo": {"message": step_obj["exception"], "line": main_line, "limitType": None} if step_obj["exception"] else None,
            "lineExecCounts": {str(main_line): 1},
            "steps": [step_obj],
            "runtimeInfo": {"engine": f".NET 8 SDK ({MEMORY_HEAP_MB}MB Cap)", "version": "dotnet", "mode": "native-instrumented"},
        }
    except subprocess.TimeoutExpired:
        return {
            "syntaxError": None,
            "totalSteps": 0,
            "maxSteps": max_cap,
            "truncatedAtLimit": True,
            "limitErrorType": "TLE",
            "elapsedMs": int(TLE_EXEC_SEC * 1000),
            "exceptionInfo": {"message": f"TimeLimitExceeded: C# user code execution exceeded {TLE_EXEC_SEC:.1f}s.", "line": 1, "limitType": "TLE"},
            "lineExecCounts": {},
            "steps": [],
            "runtimeInfo": {"engine": ".NET 8 SDK", "version": "dotnet", "mode": "native-instrumented"},
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    payload = json.loads(sys.stdin.read() or "{}")
    res = run_csharp_trace(payload.get("code", ""), payload.get("stdin", ""), payload.get("maxSteps", HARD_MAX_STEPS))
    sys.stdout.write(json.dumps(res))


if __name__ == "__main__":
    main()