#!/usr/bin/env python3
"""Reproducible A/B benchmark for Rust Wave 2 tools (ib-poller, ib-postmortem, ib-soundbank)."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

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
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, round((pct / 100.0) * (len(sorted_vals) - 1)))
    return sorted_vals[idx]


def bench_cmd(cmd: list[str], warmup: int, runs: int) -> dict[str, float | int | str]:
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
        "p95_ms": percentile(times, 95.0),
        "mem_kb": cg_kb if cg_kb is not None else int(statistics.median(rss_vals)),
        "mem_src": "cgroup-peak" if cg_kb is not None else "wait4-rss",
    }


def generate_synthetic_transcript(path: Path, cycles: int) -> None:
    lines: list[str] = []
    ts_base = 1765000000
    for i in range(cycles):
        t0 = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts_base + i * 120))
        t1 = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts_base + i * 120 + 5))
        t2 = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts_base + i * 120 + 25))
        t3 = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts_base + i * 120 + 40))
        lines.append(
            json.dumps(
                {
                    "source": "USER_EXPLICIT",
                    "type": "USER_INPUT",
                    "created_at": t0,
                    "content": f"<USER_REQUEST>\n1. Fix UI HUD opacity cycle {i} on Redmi mobile\n</USER_REQUEST>",
                    "media": [{"type": "image"}],
                }
            )
        )
        lines.append(
            json.dumps(
                {
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "created_at": t1,
                    "input_tokens": 1200,
                    "cache_read_tokens": 8800,
                    "output_tokens": 250,
                    "tool_calls": [
                        {
                            "name": "read_file",
                            "args": {"Path": '"src/ui/replayBar.js"', "StartLine": 1, "EndLine": 40},
                        },
                        {"name": "edit_file", "args": {"Path": '"src/ui/replayBar.js"'}},
                    ],
                }
            )
        )
        lines.append(
            json.dumps(
                {
                    "source": "MODEL",
                    "type": "GENERIC",
                    "created_at": t2,
                    "content": "Command exited with code 1\nAssertionError: mismatch",
                }
            )
        )
        lines.append(
            json.dumps(
                {
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "created_at": t3,
                    "input_tokens": 400,
                    "cache_read_tokens": 9600,
                    "output_tokens": 140,
                    "content": "Applied 1 edit in src/ui/replayBar.js and verified.",
                }
            )
        )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark Wave 2 Rust tools vs Python/Node")
    parser.add_argument("--warmup", type=int, default=3)
    parser.add_argument("--runs", type=int, default=15)
    parser.add_argument("--cycles", type=int, default=1000)
    args = parser.parse_args()

    node_exe = shutil.which("node") or "node"
    py_exe = sys.executable
    poller_bin = Path("tools/target/release/ib-poller")
    postmortem_bin = Path("tools/target/release/ib-postmortem")
    soundbank_bin = Path("tools/target/release/ib-soundbank")
    for b in (poller_bin, postmortem_bin, soundbank_bin):
        if not b.is_file():
            print(f"error: missing {b} (run `task tools:build`)", file=sys.stderr)
            return 1

    with tempfile.TemporaryDirectory(prefix="ib-wave2-bench-") as tmp_dir:
        tmp = Path(tmp_dir)

        # 1. ib-poller vs rpi4_deploy_poller.py (local status-json telemetry pass)
        py_poller_cmd = [
            py_exe,
            "-c",
            (
                "import datetime, importlib.util, json; "
                "spec=importlib.util.spec_from_file_location('p','scripts/rpi4_deploy_poller.py'); "
                "m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); "
                "print(json.dumps(m.build_status_payload({}, 'ok', datetime.datetime.now(datetime.timezone.utc))))"
            ),
        ]
        rs_poller_cmd = [str(poller_bin), "--status-json"]
        p_py = bench_cmd(py_poller_cmd, args.warmup, args.runs)
        p_rs = bench_cmd(rs_poller_cmd, args.warmup, args.runs)
        print(
            f"[ib-poller] status-json | "
            f"Python: {p_py['median_ms']:.2f} ms (p95 {p_py['p95_ms']:.2f}), {p_py['mem_kb']} KB ({p_py['mem_src']}) | "
            f"Rust: {p_rs['median_ms']:.2f} ms (p95 {p_rs['p95_ms']:.2f}), {p_rs['mem_kb']} KB ({p_rs['mem_src']}) | "
            f"speedup={float(p_py['median_ms']) / max(0.01, float(p_rs['median_ms'])):.2f}x"
        )

        # 2. ib-postmortem vs scripts/postmortem.mjs
        transcript_path = tmp / "transcript.jsonl"
        missing_pre = tmp / "no_coherence_pre.json"
        generate_synthetic_transcript(transcript_path, args.cycles)
        node_pm_cmd = [
            node_exe,
            "scripts/postmortem.mjs",
            "--file",
            str(transcript_path),
            "--coherence-pre",
            str(missing_pre),
            "--json",
        ]
        rs_pm_cmd = [
            str(postmortem_bin),
            "--file",
            str(transcript_path),
            "--coherence-pre",
            str(missing_pre),
            "--json",
        ]
        node_json = json.loads(subprocess.check_output(node_pm_cmd, text=True))
        rs_json = json.loads(subprocess.check_output(rs_pm_cmd, text=True))
        parity_pm = (
            node_json["summary"] == rs_json["summary"]
            and node_json["domainBreakdown"] == rs_json["domainBreakdown"]
            and node_json["cycles"] == rs_json["cycles"]
        )
        m_node = bench_cmd(node_pm_cmd, args.warmup, args.runs)
        m_rs = bench_cmd(rs_pm_cmd, args.warmup, args.runs)
        print(
            f"[ib-postmortem] {args.cycles} cycles ({transcript_path.stat().st_size // 1024} KB) | "
            f"Node: {m_node['median_ms']:.2f} ms (p95 {m_node['p95_ms']:.2f}), {m_node['mem_kb']} KB ({m_node['mem_src']}) | "
            f"Rust: {m_rs['median_ms']:.2f} ms (p95 {m_rs['p95_ms']:.2f}), {m_rs['mem_kb']} KB ({m_rs['mem_src']}) | "
            f"speedup={float(m_node['median_ms']) / max(0.01, float(m_rs['median_ms'])):.2f}x | parity={parity_pm}"
        )

        # 3. ib-soundbank vs scripts/audio/pack_bgm_soundbank.py
        sf2_path = Path("/usr/share/sounds/sf2/FluidR3_GM.sf2")
        if sf2_path.is_file():
            py_out = tmp / "py.ibsf.bin"
            rs_out = tmp / "rs.ibsf.bin"
            py_sb_cmd = [py_exe, "scripts/audio/pack_bgm_soundbank.py", str(sf2_path), str(py_out)]
            rs_sb_cmd = [str(soundbank_bin), "--sf2", str(sf2_path), "--out", str(rs_out), "--quiet"]
            subprocess.check_call(py_sb_cmd, stdout=subprocess.DEVNULL)
            subprocess.check_call(rs_sb_cmd, stdout=subprocess.DEVNULL)
            py_sha = hashlib.sha256(py_out.read_bytes()).hexdigest()
            rs_sha = hashlib.sha256(rs_out.read_bytes()).hexdigest()
            s_py = bench_cmd(py_sb_cmd, 1, max(3, args.runs // 3))
            s_rs = bench_cmd(rs_sb_cmd, 1, max(3, args.runs // 3))
            print(
                f"[ib-soundbank] SF2->IBSF 28 zones | "
                f"Python: {s_py['median_ms']:.2f} ms (p95 {s_py['p95_ms']:.2f}), {s_py['mem_kb']} KB ({s_py['mem_src']}) | "
                f"Rust: {s_rs['median_ms']:.2f} ms (p95 {s_rs['p95_ms']:.2f}), {s_rs['mem_kb']} KB ({s_rs['mem_src']}) | "
                f"speedup={float(s_py['median_ms']) / max(0.01, float(s_rs['median_ms'])):.2f}x | sha256_parity={py_sha == rs_sha}"
            )
            wav_dir = tmp / "wavs"
            wav_res = bench_cmd(
                [str(soundbank_bin), "--out", str(rs_out), "--wav-dir", str(wav_dir)],
                1,
                max(3, args.runs // 3),
            )
            print(
                f"[ib-soundbank] IBSF->28 WAVs | "
                f"Rust: {wav_res['median_ms']:.2f} ms (p95 {wav_res['p95_ms']:.2f}), {wav_res['mem_kb']} KB ({wav_res['mem_src']})"
            )
        else:
            wav_dir = tmp / "proc-wavs"
            wav_res = bench_cmd([str(soundbank_bin), "--procedural", "--wav-dir", str(wav_dir)], 1, 5)
            print(
                f"[ib-soundbank] Procedural WAV (SF2 absent): {wav_res['median_ms']:.2f} ms, {wav_res['mem_kb']} KB"
            )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
