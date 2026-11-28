#!/usr/bin/env python3
"""
Code-D-Buggy Centralized Sandbox Resource Limits Configuration
================================================================

Adjust ACTIVE_PRESET (or override individual values below) to tune:
  1. TLE Limit    -> User-code execution wall-time & CPU-time cap (excludes compile time)
  2. Memory Limit -> Per-execution RAM cap (V8 heap, JVM -Xmx, .NET GC heap, Go GOMEMLIMIT, Linux RLIMIT_AS)
  3. CPU Limit    -> Linux RLIMIT_CPU (seconds of pure CPU time) & process nice/priority throttling

================================================================================
RECOMMENDED HOSTING PRESETS: (TLE_SEC, MEMORY_MB, CPU_SEC, MAX_STEPS)
================================================================================

1. "FREE_512MB" -> (TLE=5.0s, Memory=64 MB runtime / 192 MB native AS, CPU=2s, Steps=2000)
   - Best for: Render Free, Railway Trial, Fly.io 512MB, Koyeb Nano (0.1 vCPU, 512 MB RAM).
   - Why these numbers:
     * 512 MB total container RAM minus ~220 MB for Spring Boot + OS leaves ~290 MB headroom.
     * Capping user runtimes at 64 MB heap (192 MB virtual address space for C/C++/Rust/GDB)
       prevents Out-Of-Memory (OOM) container crashes and billing overages.
     * 5.0s user execution TLE + 2s pure CPU cap prevents slow 0.1 vCPU starvation while
       still catching infinite loops immediately.

2. "STARTER_1GB" -> (TLE=8.0s, Memory=128 MB runtime / 320 MB native AS, CPU=4s, Steps=5000)
   - Best for: $5-$7/mo cloud instances (0.5 vCPU, 1 GB RAM).
   - Why these numbers:
     * Doubles heap headroom for larger recursion trees, DP tables, and STL/Collections demos.
     * Allows 5,000 trace steps without noticeable serialization lag.

3. "PRO_2GB" -> (TLE=12.0s, Memory=256 MB runtime / 512 MB native AS, CPU=8s, Steps=10000)
   - Best for: 1-2 vCPU, 2 GB+ RAM VPS or dedicated container.
   - Why these numbers:
     * Supports heavy graph algorithms, large sorting visualizations, and multi-class OOP traces.

4. "LOCAL_DEV" -> (TLE=15.0s, Memory=512 MB runtime / 1024 MB native AS, CPU=15s, Steps=20000)
   - Best for: Local laptop/workstation development (8 GB - 32 GB RAM).
   - Why these numbers:
     * Generous limits for stress-testing complex programs locally without hitting caps.
================================================================================
"""

import os

# Choose one of: "FREE_512MB", "STARTER_1GB", "PRO_2GB", "LOCAL_DEV"
ACTIVE_PRESET = os.environ.get("CDB_SANDBOX_PRESET", "PRO_2GB")

PRESETS = {
    "FREE_512MB": {
        "description": "0.1 vCPU / 512 MB RAM free hosting tier",
        "tle_exec_sec": 5.0,          # Max user-code execution time (excludes compilation)
        "compile_timeout_sec": 25,    # Max compiler/startup time on slow 0.1 vCPU
        "memory_heap_mb": 64,         # JS V8 / Java -Xmx / .NET GC / Go GOMEMLIMIT
        "memory_native_as_mb": 192,   # Linux RLIMIT_AS virtual memory cap for Python/C/C++/Rust
        "cpu_time_sec": 2,            # Linux RLIMIT_CPU (pure CPU burn seconds before SIGKILL)
        "cpu_nice": 10,               # Lower OS scheduling priority (+10) so host web server stays responsive
        "max_steps": 2000,            # Hard step cap across all languages
        "max_heap_objects": 400,      # Max serialized heap objects per step snapshot
    },
    "STARTER_1GB": {
        "description": "0.5 vCPU / 1 GB RAM starter tier",
        "tle_exec_sec": 8.0,
        "compile_timeout_sec": 20,
        "memory_heap_mb": 128,
        "memory_native_as_mb": 320,
        "cpu_time_sec": 4,
        "cpu_nice": 5,
        "max_steps": 5000,
        "max_heap_objects": 600,
    },
    "PRO_2GB": {
        "description": "1-2 vCPU / 2 GB RAM production tier",
        "tle_exec_sec": 12.0,
        "compile_timeout_sec": 15,
        "memory_heap_mb": 256,
        "memory_native_as_mb": 512,
        "cpu_time_sec": 8,
        "cpu_nice": 0,
        "max_steps": 10000,
        "max_heap_objects": 1000,
    },
    "LOCAL_DEV": {
        "description": "Local workstation development (unrestricted)",
        "tle_exec_sec": 15.0,
        "compile_timeout_sec": 15,
        "memory_heap_mb": 512,
        "memory_native_as_mb": 1024,
        "cpu_time_sec": 15,
        "cpu_nice": 0,
        "max_steps": 20000,
        "max_heap_objects": 1500,
    },
}

_CFG = PRESETS.get(ACTIVE_PRESET, PRESETS["FREE_512MB"])

# Optional environment-variable overrides (e.g., CDB_TLE_SEC=6.0, CDB_MEM_HEAP_MB=96, CDB_CPU_SEC=3)
TLE_EXEC_SEC: float = float(os.environ.get("CDB_TLE_SEC", _CFG["tle_exec_sec"]))
COMPILE_TIMEOUT_SEC: int = int(os.environ.get("CDB_COMPILE_SEC", _CFG["compile_timeout_sec"]))
MEMORY_HEAP_MB: int = int(os.environ.get("CDB_MEM_HEAP_MB", _CFG["memory_heap_mb"]))
MEMORY_NATIVE_AS_MB: int = int(os.environ.get("CDB_MEM_NATIVE_MB", _CFG["memory_native_as_mb"]))
CPU_TIME_SEC: int = int(os.environ.get("CDB_CPU_SEC", _CFG["cpu_time_sec"]))
CPU_NICE: int = int(os.environ.get("CDB_CPU_NICE", _CFG["cpu_nice"]))
HARD_MAX_STEPS: int = int(os.environ.get("CDB_MAX_STEPS", _CFG["max_steps"]))
MAX_HEAP_OBJECTS: int = int(os.environ.get("CDB_MAX_HEAP_OBJECTS", _CFG["max_heap_objects"]))


def dotnet_heap_hex() -> str:
    """Returns DOTNET_GCHeapHardLimit in hex bytes (e.g., 64 MB -> '0x4000000')."""
    return hex(MEMORY_HEAP_MB * 1024 * 1024)


def apply_posix_limits(use_native_as: bool = True) -> None:
    """
    Applies OS-level CPU & memory caps inside child processes on Linux/macOS:
      - RLIMIT_CPU: Kills pure CPU-spinning infinite loops after CPU_TIME_SEC
      - RLIMIT_AS:  Caps virtual memory allocation to MEMORY_NATIVE_AS_MB
      - os.nice():  Lowers CPU scheduling priority so Spring Boot never freezes
    """
    try:
        os.nice(CPU_NICE)
    except Exception:
        pass
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_CPU, (CPU_TIME_SEC, CPU_TIME_SEC + 1))
        if use_native_as:
            mem_bytes = MEMORY_NATIVE_AS_MB * 1024 * 1024
            resource.setrlimit(resource.RLIMIT_AS, (mem_bytes, mem_bytes))
    except Exception:
        pass