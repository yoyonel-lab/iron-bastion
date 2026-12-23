#!/usr/bin/env python3
"""Reproducible A/B benchmark: Node `scripts/inspect_ibr2.mjs` vs Rust `ib-ibr2`."""

from __future__ import annotations

import argparse
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

FIXTURES = (
    "replays/campaign.ibr2",
    "replays/sector1.ibr2",
    "replays/sector2.ibr2",
    "replays/sector3.ibr2",
)

DEFAULT_WARMUP = 5
DEFAULT_RUNS = 30
P95_PCT = 95.0

MEM_PEAK_RE = re.compile(r"Memory peak:\s*([0-9]+(?:\.[0-9]+)?)\s*([KMG]?)\b", re.IGNORECASE)


def run_timed(cmd: list[str]) -> tuple[float, int]:
    """Run cmd and return (wall_ms, wait4_ru_maxrss_kb)."""
    t0 = time.perf_counter()
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    _, status, rusage = os.wait4(proc.pid, 0)
    wall_ms = (time.perf_counter() - t0) * 1000.0
    stderr = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
    if proc.stderr:
        proc.stderr.close()
    if not os.WIFEXITED(status) or os.WEXITSTATUS(status) != 0:
        raise RuntimeError(f"Command failed ({cmd}): {stderr.strip()}")
    return wall_ms, int(rusage.ru_maxrss)


def measure_cgroup_peak_kb(cmd: list[str]) -> int | None:
    """Measure exact kernel cgroup v2 MemoryPeak in KiB (0 parent-fork floor)."""
    if not shutil.which("systemd-run"):
        return None
    resolved = [str(Path(cmd[0]).resolve()) if Path(cmd[0]).exists() else cmd[0], *cmd[1:]]
    proc = subprocess.run(
        ["systemd-run", "--user", "--wait", "--collect", "-p", "MemoryAccounting=yes", "--", *resolved],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return None
    m = MEM_PEAK_RE.search(proc.stderr)
    if not m:
        return None
    val = float(m.group(1))
    unit = m.group(2).upper()
    if unit == "G":
        return round(val * 1024 * 1024)
    if unit == "M":
        return round(val * 1024)
    if unit == "K":
        return round(val)
    return max(1, round(val / 1024))


def percentile(sorted_vals: list[float], pct: float) -> float:
    """Return the nearest-rank percentile from a pre-sorted list of floats.

    Returns `0.0` when `sorted_vals` is empty; caller must sort beforehand.

    Args:
        sorted_vals: Values sorted in ascending order.
        pct: Percentile in `[0, 100]`.

    Returns:
        Element at the rounded percentile index, or `0.0` if empty.
    """
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, round((pct / 100.0) * (len(sorted_vals) - 1)))
    return sorted_vals[idx]


def bench_cmd(cmd: list[str], warmup: int, runs: int) -> dict[str, float | int | str]:
    """Run warmup + timed iterations of `cmd` and summarize latency and peak memory.

    Prefers an isolated kernel cgroup v2 `MemoryPeak` probe (via `systemd-run`)
    to avoid parent-fork RSS inflation; falls back to median `wait4` `ru_maxrss`.

    Args:
        cmd: Executable and arguments to benchmark.
        warmup: Unmeasured runs executed first to warm OS/file caches.
        runs: Number of measured iterations.

    Returns:
        Dict with `median_ms`, `p95_ms`, `mem_kb`, and `mem_src`
        (`"cgroup-peak"` or `"wait4-rss"`).
    """
    for _ in range(warmup):
        run_timed(cmd)
    times: list[float] = []
    rss_vals: list[int] = []
    for _ in range(runs):
        ms, rss = run_timed(cmd)
        times.append(ms)
        rss_vals.append(rss)
    times.sort()
    cg_kb = measure_cgroup_peak_kb(cmd)
    return {
        "median_ms": statistics.median(times),
        "p95_ms": percentile(times, P95_PCT),
        "mem_kb": cg_kb if cg_kb is not None else int(statistics.median(rss_vals)),
        "mem_src": "cgroup-peak" if cg_kb is not None else "wait4-rss",
    }


def main() -> int:
    """CLI entry point comparing Node `inspect_ibr2.mjs` vs Rust `ib-ibr2` in a Markdown table.

    Measures an empty `node -e ''` startup baseline, then benchmarks each fixture in
    `FIXTURES` across `summary` and `domain` modes, followed by a single-process
    Rust batch `--check` over all four fixtures.

    Returns:
        `0` on success, `1` if the release binary passed via `--bin` is missing.
    """
    parser = argparse.ArgumentParser(description="Benchmark Node inspect_ibr2 vs Rust ib-ibr2")
    parser.add_argument("--warmup", type=int, default=DEFAULT_WARMUP)
    parser.add_argument("--runs", type=int, default=DEFAULT_RUNS)
    parser.add_argument("--bin", default="tools/target/release/ib-ibr2")
    args = parser.parse_args()

    rust_bin = Path(args.bin)
    if not rust_bin.is_file():
        print(f"error: missing release binary {rust_bin} (run `task tools:build`)", file=sys.stderr)
        return 1

    bin_kb = rust_bin.stat().st_size / 1024.0
    mem_mode = (
        "cgroup v2 MemoryPeak (1 isolated probe/mode, 0 parent-fork bias)"
        if shutil.which("systemd-run")
        else "wait4 ru_maxrss"
    )
    node_exe = shutil.which("node") or "node"
    node_boot = bench_cmd([node_exe, "-e", ""], args.warmup, args.runs)
    print(
        f"Binary: {rust_bin} ({bin_kb:.1f} KiB) | CLI end-to-end (incl. startup + Node disk unpack) | "
        f"warmup={args.warmup}, runs={args.runs} | mem={mem_mode}"
    )
    print(
        f"Baseline empty `node -e ''` startup: median={node_boot['median_ms']:.2f} ms, "
        f"p95={node_boot['p95_ms']:.2f} ms, peak mem={node_boot['mem_kb']} KB"
    )
    print(
        "| Fixture | Mode | Node med (ms) | Node p95 (ms) | Node Mem (KB) | Rust med (ms) | Rust p95 (ms) | Rust Mem (KB) | Speedup (med) | Mem delta |"
    )
    print("| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")

    with tempfile.TemporaryDirectory(prefix="ib-ibr2-bench-") as tmp_dir:
        for fixture in FIXTURES:
            abs_fixture = str(Path(fixture).resolve())
            for label, node_view, rust_flag in (
                ("summary", "none", "--summary"),
                ("domain", "domain", "--domain"),
            ):
                node_cmd = [
                    shutil.which("node") or "node",
                    str(Path("scripts/inspect_ibr2.mjs").resolve()),
                    "--file",
                    abs_fixture,
                    "--view",
                    node_view,
                    "--out-dir",
                    tmp_dir,
                ]
                rust_cmd = [str(rust_bin.resolve()), "--file", abs_fixture, rust_flag]
                n = bench_cmd(node_cmd, args.warmup, args.runs)
                r = bench_cmd(rust_cmd, args.warmup, args.runs)
                speedup = float(n["median_ms"]) / max(float(r["median_ms"]), 1e-6)
                mem_pct = (int(r["mem_kb"]) - int(n["mem_kb"])) / max(int(n["mem_kb"]), 1) * 100.0
                print(
                    f"| `{Path(fixture).name}` | {label} | {n['median_ms']:.2f} | {n['p95_ms']:.2f} | "
                    f"{n['mem_kb']} | {r['median_ms']:.2f} | {r['p95_ms']:.2f} | "
                    f"{r['mem_kb']} | **{speedup:.1f}x** | {mem_pct:+.1f}% |"
                )

        batch_cmd = [str(rust_bin.resolve()), "--check", *[str(Path(f).resolve()) for f in FIXTURES]]
        b = bench_cmd(batch_cmd, args.warmup, args.runs)
        print(
            f"\nBatch `--check` 4 fixtures (1 process Rust): median={b['median_ms']:.2f} ms, "
            f"p95={b['p95_ms']:.2f} ms, peak mem={b['mem_kb']} KB ({b['mem_src']})"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
