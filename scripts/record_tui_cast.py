#!/usr/bin/env python3
"""
Deterministic headless PTY recorder that captures an asciinema v2 `.cast` walkthrough
of `scripts/inspect_ibr2.mjs` (all 4 tabs + live `ksv` Kaitai pivot) on the canonical
reference replay (`replays/campaign.ibr2`).

Uses virtual playback pacing by default (~3s wall-clock -> crisp 36s `.cast` playback)
with live step-by-step terminal progress. Pass `--realtime` for wall-clock recording.
Zero external Python dependencies (uses stdlib `pty`, `select`, `termios`, `json`).
"""

import argparse
import fcntl
import json
import os
import pty
import select
import shutil
import struct
import subprocess
import sys
import termios
import time

# (display_delay_sec, real_settle_sec, raw_bytes_to_send, progress_label)
DEMO_SCRIPT = [
    # Tab 1: Synthèse
    (2.0, 0.25, b"\x1b[B", "Tab 1 Synthèse → Intégrité"),
    (0.7, 0.06, b"\x1b[B", "Tab 1 Synthèse → Raw IBR2"),
    (0.7, 0.06, b"\x1b[B", "Tab 1 Synthèse → Bin CPs"),
    (0.7, 0.06, b"\x1b[B", "Tab 1 Synthèse → Profil Combat"),
    (1.0, 0.06, b"\r", "Tab 1 → Enter (Tab 2 Timeline)"),
    # Tab 2: Timeline & Sparklines + live SoA Hex
    (1.4, 0.08, b"\x1b[B", "Tab 2 Timeline → défilement"),
    (0.45, 0.05, b"\x1b[B", ""),
    (0.45, 0.05, b"\x1b[6~", "Tab 2 Timeline → PgDn (curseur ▲ sparklines)"),
    (0.65, 0.05, b"\x1b[6~", ""),
    (0.65, 0.05, b"\x1b[6~", ""),
    (0.9, 0.06, b"\r", "Tab 2 Timeline → Enter (Octets bruts SoA)"),
    (1.8, 0.06, b"\x1b[B", "Tab 2 Hex SoA → mise à jour live"),
    (0.9, 0.06, b"\x1b[B", ""),
    (1.2, 0.06, b"f", "Tab 2 Filtre [f] → Secteurs (2)"),
    (1.5, 0.08, b"\r", "Tab 2 → Enter S1->S2 (Tab 3 Checkpoints)"),
    # Tab 3: Checkpoints 192 o
    (2.2, 0.08, b"\x1b[B", "Tab 3 Checkpoints → S3 Amazon + Δ S2->S3"),
    (1.5, 0.08, b"h", "Tab 3 Checkpoints → [h] Hexdump 192 o (4 blocs)"),
    (2.4, 0.08, b"\x1b", "Tab 3 Checkpoints → Esc (fermer hex)"),
    (0.8, 0.06, b"\x1b[C", "Tab 3 → Flèche droite (Tab 4 Anatomie)"),
    # Tab 4: Anatomie Binaire
    (2.4, 0.12, b"\x1b[B", "Tab 4 Anatomie Binaire → meta"),
    (0.7, 0.06, b"\x1b[B", "Tab 4 Anatomie Binaire → sx_hi"),
    (0.8, 0.06, b"\r", "Tab 4 Anatomie → Enter (Profil Top-5 + LZ77)"),
    (2.2, 0.06, b"\x1b[B", "Tab 4 Anatomie → sx_lo"),
    (1.5, 0.06, b"\r", "Tab 4 Anatomie → fermer profil"),
    # Pivot live ksv (tuple optional 5th elem = wait_marker bytes)
    (0.9, 5.0, b"k", "Pivot live [k] → ksv (docs/specs/ibr2.ksy)", b"00000000:"),
    (1.8, 0.35, b"\x1b[C", "ksv → déplier arbre IBR2"),
    (0.9, 0.35, b"\x1b[B", "ksv → sélectionner header"),
    (0.9, 0.35, b"\x1b[C", "ksv → déplier header"),
    (1.6, 2.0, b"q", "ksv → quitter & retour TUI", b"Retour depuis ksv"),
    (1.2, 0.3, b"q", "TUI → quitter proprement"),
]


def set_pty_size(fd: int, rows: int, cols: int) -> None:
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)


def drain_until_quiet(master_fd: int, max_wait: float, quiet_gap: float, marker: bytes = b"") -> bytes:
    """Reads PTY output until `max_wait` expires or stream stays quiet (after `marker` if specified)."""
    buf = bytearray()
    deadline = time.monotonic() + max_wait
    last_rx = None
    marker_seen = not marker
    while True:
        now = time.monotonic()
        rem = deadline - now
        if rem <= 0:
            break
        if marker_seen and last_rx is not None and (now - last_rx) >= quiet_gap:
            break
        wait = min(0.03, rem)
        ready, _, _ = select.select([master_fd], [], [], wait)
        if not ready:
            continue
        try:
            chunk = os.read(master_fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        buf.extend(chunk)
        last_rx = time.monotonic()
        if not marker_seen and marker in buf:
            marker_seen = True
    return bytes(buf)


def log_progress(idx: int, total: int, v_time: float, label: str) -> None:
    if not label:
        return
    sys.stdout.write(f"  [{idx:02d}/{total:02d}] {v_time:5.1f}s  {label}\n")
    sys.stdout.flush()


def record_cast(out_path: str, replay_file: str, cols: int, rows: int, realtime: bool = False) -> dict:
    master_fd, slave_fd = pty.openpty()
    set_pty_size(slave_fd, rows, cols)
    set_pty_size(master_fd, rows, cols)

    env = os.environ.copy()
    env["TERM"] = "xterm-256color"
    env["COLORTERM"] = "truecolor"
    env.pop("NO_COLOR", None)

    cmd = ["node", "./scripts/inspect_ibr2.mjs", "--file", replay_file, "--view", "tui"]
    wall_t0 = time.monotonic()
    print(
        f"Capture PTY asciinema v2 ({cols}x{rows}, {'temps réel' if realtime else 'horloge virtuelle rapide'})..."
    )
    proc = subprocess.Popen(
        cmd,
        stdin=slave_fd,
        stdout=slave_fd,
        stderr=slave_fd,
        env=env,
        close_fds=True,
    )
    os.close(slave_fd)

    has_ksv = shutil.which("ksv") is not None
    script = list(DEMO_SCRIPT)
    if not has_ksv:
        print("  ! ksv absent du PATH — étapes pivot ksv ignorées proprement.")
        script = [s for s in script if not s[3].startswith(("Pivot live [k]", "ksv →"))]

    events: list = []
    v_clock = 0.0
    total_steps = len(script)
    try:
        # Initial boot frame (Tab 1 Synthèse)
        init_out = drain_until_quiet(master_fd, 1.5, 0.12)
        if init_out:
            events.append([0.0, "o", init_out.decode("utf-8", errors="replace")])
        log_progress(0, total_steps, 0.0, "Démarrage TUI (Tab 1 Synthèse)")

        for idx, step in enumerate(script, 1):
            disp_delay, settle_s, key_bytes, label = step[:4]
            marker = step[4] if len(step) > 4 else b""
            if proc.poll() is not None:
                break
            if realtime:
                extra = drain_until_quiet(master_fd, disp_delay, disp_delay)
                v_clock = round(time.monotonic() - wall_t0, 4)
            else:
                v_clock = round(v_clock + disp_delay, 4)
                extra = b""
            if extra:
                events.append([v_clock, "o", extra.decode("utf-8", errors="replace")])

            log_progress(idx, total_steps, v_clock, label)
            os.write(master_fd, key_bytes)
            out = drain_until_quiet(master_fd, settle_s, min(0.18, settle_s), marker=marker)
            if out:
                ts = round(time.monotonic() - wall_t0, 4) if realtime else v_clock
                events.append([ts, "o", out.decode("utf-8", errors="replace")])

        tail = drain_until_quiet(master_fd, 0.4, 0.1)
        if tail:
            ts = round(time.monotonic() - wall_t0, 4) if realtime else round(v_clock + 0.3, 4)
            events.append([ts, "o", tail.decode("utf-8", errors="replace")])
    finally:
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        os.close(master_fd)

    header = {
        "version": 2,
        "width": cols,
        "height": rows,
        "timestamp": 1767225600,
        "title": "Iron Bastion — Inspecteur CLI/TUI IBR2 (4 onglets + pivot ksv)",
        "env": {"TERM": "xterm-256color", "SHELL": "/bin/bash"},
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(header, ensure_ascii=False) + "\n")
        fh.writelines(json.dumps(ev, ensure_ascii=False) + "\n" for ev in events)

    wall_s = time.monotonic() - wall_t0
    dur = events[-1][0] if events else 0.0
    return {
        "out": out_path,
        "events": len(events),
        "durationSec": dur,
        "wallSec": wall_s,
        "exitCode": proc.returncode,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="docs/public/demos/ibr2-inspector-demo.cast")
    ap.add_argument("--file", default="replays/campaign.ibr2")
    ap.add_argument("--cols", type=int, default=118)
    ap.add_argument("--rows", type=int, default=32)
    ap.add_argument(
        "--realtime", action="store_true", help="Record in real wall-clock time instead of fast virtual clock"
    )
    args = ap.parse_args()
    res = record_cast(args.out, args.file, args.cols, args.rows, realtime=args.realtime)
    print(
        f"✓ Recorded {res['out']} ({os.path.getsize(res['out'])} B, {res['events']} frames, lecture {res['durationSec']:.1f}s, capturé en {res['wallSec']:.2f}s, exit={res['exitCode']})"
    )
    print("  -> Rejouer dans le terminal : task replay:demo:play")


if __name__ == "__main__":
    main()
