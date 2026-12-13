import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const POLLER_PATH = path.resolve(process.cwd(), 'scripts/rpi4_deploy_poller.py');

test('rpi4_deploy_poller heartbeat, status payload, history cap & error log formatting', () => {
  const pyScript = `
import datetime, importlib.util, json, subprocess, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("poller", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

with tempfile.TemporaryDirectory() as td:
    mod.STATE_DIR = Path(td)
    mod.STATUS_CACHE_FILE = Path(td) / "cd_status.json"
    mod.HEARTBEAT_INTERVAL_SEC = 600

    # 1. Heartbeat gating
    assert mod.should_send_heartbeat({}, 1000.0) is True
    assert mod.should_send_heartbeat({"status": "ok", "_lastPushEpoch": 900}, 1000.0) is False
    assert mod.should_send_heartbeat({"status": "ok", "_lastPushEpoch": 300}, 1000.0) is True
    assert mod.should_send_heartbeat({"status": "error", "_lastPushEpoch": 995}, 1000.0) is True

    # 2. Payload + history cap (20 max) + error clearing on ok
    now = datetime.datetime(2026, 12, 10, 22, 0, 0, tzinfo=datetime.timezone.utc)
    cache = {
        "status": "error",
        "lastError": {"message": "old"},
        "history": [{"releaseId": f"r{i}", "status": "ok"} for i in range(25)],
    }
    entry = {"releaseId": "rNew", "version": "0.13.3", "commitSha": "abc1234", "status": "ok"}
    payload = mod.build_status_payload(cache, "ok", now, latest_run={"id": 42, "head_sha": "abc1234"}, deploy_entry=entry)
    assert payload["schemaVersion"] == 1
    assert payload["status"] == "ok"
    assert payload["lastTickUtc"] == "2026-12-10T22:00:00Z"
    assert payload["lastError"] is None
    assert payload["lastDeploy"]["releaseId"] == "rNew"
    assert len(payload["history"]) == mod.HISTORY_MAX
    assert payload["history"][0]["releaseId"] == "rNew"
    assert payload["latestGreenRun"]["runId"] == "42"

    # 3. Error tail formatting & truncation
    err = subprocess.CalledProcessError(255, ["ssh", "o2switch"], output="out_line", stderr="X" * 5000)
    tail = mod.format_exception_tail(err)
    assert "returncode: 255" not in tail and len(tail) <= mod.LOG_TAIL_MAX_CHARS + 32
    assert "X" * 100 in tail
    assert tail.startswith("...(truncated)\\n")

    # 3b. run(..., capture=False) captures real stderr on failure & TimeoutExpired bytes decoding
    try:
        mod.run(
            [sys.executable, "-c", "import sys; sys.stderr.write('real_stderr_boom\\\\n'); sys.exit(2)"],
            capture=False,
        )
        raise AssertionError("Expected CalledProcessError")
    except subprocess.CalledProcessError as run_exc:
        assert run_exc.returncode == 2
        assert "real_stderr_boom" in run_exc.stderr
        assert "real_stderr_boom" in mod.format_exception_tail(run_exc)

    to_exc = subprocess.TimeoutExpired(["ssh", "o2switch"], 30, output=b"out_bytes", stderr=b"err_bytes")
    to_tail = mod.format_exception_tail(to_exc)
    assert "timeout: 30s" in to_tail and "out_bytes" in to_tail and "err_bytes" in to_tail

    # 3c. 20 error history rows capped + byte-budget trim keeps wire JSON <= 96 KiB
    err_cache = {}
    big_tail = "E" * 4096
    for i in range(20):
        err_entry = {
            "releaseId": "",
            "version": "",
            "commitSha": f"sha{i:04d}",
            "ciRunId": str(i),
            "deployedAtUtc": "2026-12-10T22:00:00Z",
            "durationSec": 1.5,
            "status": "error",
            "stage": "rsync",
            "errorMessage": "M" * 300,
            "logTail": big_tail,
        }
        err_cache = mod.build_status_payload(
            err_cache,
            "error",
            now,
            deploy_entry=err_entry,
            error_info={"atUtc": "2026-12-10T22:00:00Z", "stage": "rsync", "message": "boom", "logTail": big_tail},
        )
    assert len(err_cache["history"]) == 20
    assert all(len(r["logTail"]) <= mod.HISTORY_LOG_TAIL_MAX_CHARS for r in err_cache["history"])
    assert len(err_cache["lastError"]["logTail"]) >= 4096
    assert len(mod._wire_json_text(err_cache).encode("utf-8")) <= mod.STATUS_MAX_JSON_BYTES

    huge_cache = {
        "history": [
            {"status": "error", "errorMessage": "Z" * 8000, "logTail": "L" * 1024} for _ in range(20)
        ]
    }
    trimmed = mod.build_status_payload(huge_cache, "ok", now)
    assert len(mod._wire_json_text(trimmed).encode("utf-8")) <= mod.STATUS_MAX_JSON_BYTES
    assert len(trimmed["history"]) < 20

    # 4. Cache roundtrip + host/poller metadata
    mod.save_status_cache(payload)
    loaded = mod.load_status_cache()
    assert loaded["lastDeploy"]["version"] == "0.13.3"
    meta = mod.collect_poller_meta()
    assert len(meta["pollerSha256"]) == 12
    assert meta["heartbeatIntervalSec"] == 600

    # 5. _emit_status + push_cd_status strips _lastPushEpoch on wire and persists cache once
    save_calls = []
    wire_captures = []
    orig_save = mod.save_status_cache
    orig_run = mod.run

    def tracked_save(p):
        save_calls.append(dict(p))
        return orig_save(p)

    def fake_ssh_run(cmd, **kwargs):
        wire_captures.append(kwargs.get("input_text", ""))
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    mod.save_status_cache = tracked_save
    mod.run = fake_ssh_run
    try:
        mod._emit_status({}, "ok")
    finally:
        mod.save_status_cache = orig_save
        mod.run = orig_run

    assert len(save_calls) == 1
    assert len(wire_captures) == 1
    wire_obj = json.loads(wire_captures[0])
    assert "_lastPushEpoch" not in wire_obj
    assert not any(k.startswith("_") for k in wire_obj)
    persisted = mod.load_status_cache()
    assert isinstance(persisted.get("_lastPushEpoch"), int)
    print("PY_UNIT_OK")
`;
  const out = execFileSync('python3', ['-c', pyScript, POLLER_PATH], { encoding: 'utf8' });
  assert.match(out, /PY_UNIT_OK/);
});
