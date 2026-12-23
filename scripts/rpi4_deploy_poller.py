#!/usr/bin/env python3
"""Zero-RAM-idle atomic o2switch CD poller for Iron Bastion (Raspberry Pi 4 systemd --user timer)."""

import datetime
import fcntl
import hashlib
import json
import os
import platform
import posixpath
import shlex
import socket
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

REPO = os.environ.get("IB_CD_REPO", "yoyonel-lab/iron-bastion")
WORKFLOW_NAME = os.environ.get("IB_CD_WORKFLOW", "ci-cd")
SSH_HOST = os.environ.get("IB_CD_SSH_HOST", "o2switch")
REMOTE_PUBLIC_HTML = os.environ.get("IB_CD_REMOTE_PUBLIC_HTML", "public_html/iron-bastion")
REMOTE_RELEASES_DIR = os.environ.get("IB_CD_REMOTE_RELEASES_DIR", "iron-bastion-releases")
BASE_URL = os.environ.get("IB_CD_BASE_URL", "https://2026-pydbsrt.fr/iron-bastion/")
KEEP_RELEASES = int(os.environ.get("IB_CD_KEEP_RELEASES", "5"))
RSYNC_BWLIMIT_KBPS = os.environ.get("IB_CD_RSYNC_BWLIMIT_KBPS", "20000")
HEARTBEAT_INTERVAL_SEC = int(os.environ.get("IB_CD_HEARTBEAT_INTERVAL_SEC", "600"))
HISTORY_MAX = 20
LOG_TAIL_MAX_CHARS = 4096
HISTORY_LOG_TAIL_MAX_CHARS = 1024
STATUS_MAX_JSON_BYTES = 96 * 1024
POLLER_SHA_PREFIX_LEN = 12
COMMIT_SHA_SHORT_LEN = 7
SSH_CONNECT_TIMEOUT_SEC = 15
SSH_PUSH_TIMEOUT_SEC = 30
GH_STATUS_DESC_MAX_CHARS = 135
GH_RUNS_PER_PAGE = 30
HTTP_TIMEOUT_SEC = 10
ERROR_MESSAGE_MAX_CHARS = 300

HOME = Path.home()
BASE_DIR = HOME / "iron-bastion-cd"
REPO_DIR = BASE_DIR / "repo"
STATE_DIR = HOME / ".local/state/iron-bastion-cd"
STATE_FILE = STATE_DIR / "last_sha.txt"
STATUS_CACHE_FILE = STATE_DIR / "cd_status.json"
_RUNTIME_DIR = os.environ.get("XDG_RUNTIME_DIR", "")
LOCK_FILE = (
    Path(_RUNTIME_DIR) / "iron-bastion-deploy.lock"
    if _RUNTIME_DIR and Path(_RUNTIME_DIR).is_dir()
    else STATE_DIR / "deploy.lock"
)
CMD_TIMEOUT_SEC = int(os.environ.get("IB_CD_CMD_TIMEOUT_SEC", "300"))


def utc_now():
    """Return the current timezone-aware UTC `datetime`."""
    return datetime.datetime.now(datetime.timezone.utc)


def utc_iso(dt=None):
    """Format `dt` (or current UTC time) as an ISO-8601 `Z` timestamp string."""
    return (dt or utc_now()).strftime("%Y-%m-%dT%H:%M:%SZ")


def run(cmd, cwd=None, check=True, capture=False, timeout=CMD_TIMEOUT_SEC, input_text=None):
    """Execute a subprocess command with optional streaming, stdin, and timeout.

    When `capture` is `False`, replays captured stdout/stderr directly to the
    current process streams and flushes immediately for systemd journal visibility.

    Raises:
        subprocess.CalledProcessError: If `check` is `True` and exit code is non-zero.
        subprocess.TimeoutExpired: If the command exceeds `timeout` seconds.
    """
    proc = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        check=False,
        text=True,
        input=input_text,
        timeout=timeout,
        capture_output=True,
    )
    if not capture:
        if proc.stdout:
            sys.stdout.write(proc.stdout)
            sys.stdout.flush()
        if proc.stderr:
            sys.stderr.write(proc.stderr)
            sys.stderr.flush()
    if check and proc.returncode != 0:
        raise subprocess.CalledProcessError(proc.returncode, cmd, output=proc.stdout, stderr=proc.stderr)
    return proc


def collect_host_metrics():
    """Sample best-effort host telemetry from Linux sysfs/procfs (`load1m`, `cpuTempC`, `ramUsedPct`, `diskUsedPct`).

    Missing or unreadable metrics are silently omitted so the poller degrades cleanly
    on non-RPi4 hosts.
    """
    metrics = {}
    try:
        load1 = float(Path("/proc/loadavg").read_text(encoding="utf-8").split()[0])
        metrics["load1m"] = round(load1, 2)
    except (OSError, ValueError, IndexError):
        pass
    try:
        temp_raw = Path("/sys/class/thermal/thermal_zone0/temp").read_text(encoding="utf-8").strip()
        metrics["cpuTempC"] = round(int(temp_raw) / 1000.0, 1)
    except (OSError, ValueError):
        pass
    try:
        meminfo = {}
        for line in Path("/proc/meminfo").read_text(encoding="utf-8").splitlines():
            parts = line.split(":")
            if len(parts) == 2:
                meminfo[parts[0].strip()] = int(parts[1].strip().split()[0])
        total = meminfo.get("MemTotal", 0)
        avail = meminfo.get("MemAvailable", meminfo.get("MemFree", 0))
        if total > 0:
            metrics["ramUsedPct"] = round(((total - avail) / total) * 100.0, 1)
    except (OSError, ValueError, IndexError):
        pass
    try:
        st = os.statvfs(str(HOME))
        total_b = st.f_blocks * st.f_frsize
        free_b = st.f_bavail * st.f_frsize
        if total_b > 0:
            metrics["diskUsedPct"] = round(((total_b - free_b) / total_b) * 100.0, 1)
    except OSError:
        pass
    return metrics


def collect_poller_meta():
    """Return static poller identity metadata including hostname, Python version, and script SHA-256 prefix."""
    sha_short = ""
    try:
        sha_short = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:POLLER_SHA_PREFIX_LEN]
    except OSError:
        pass
    return {
        "hostname": socket.gethostname(),
        "pythonVersion": platform.python_version(),
        "pollerSha256": sha_short,
        "heartbeatIntervalSec": HEARTBEAT_INTERVAL_SEC,
    }


def load_status_cache():
    """Load the persisted local status JSON cache, returning `{}` if missing or corrupt."""
    if not STATUS_CACHE_FILE.is_file():
        return {}
    try:
        data = json.loads(STATUS_CACHE_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_status_cache(payload):
    """Atomically write `payload` to `STATUS_CACHE_FILE` via a `.json.tmp` rename."""
    STATUS_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATUS_CACHE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(STATUS_CACHE_FILE)


def _coerce_text(val):
    if val is None:
        return ""
    if isinstance(val, bytes):
        return val.decode("utf-8", errors="replace").strip()
    return str(val).strip()


def _cap_tail(text, max_chars):
    if not isinstance(text, str) or len(text) <= max_chars:
        return text
    prefix = "...(truncated)\n"
    if max_chars <= len(prefix):
        return text[-max_chars:]
    return prefix + text[-(max_chars - len(prefix)) :]


def format_exception_tail(exc):
    """Format an exception (plus subprocess cmd/stdout/stderr when present) capped to `LOG_TAIL_MAX_CHARS`."""
    parts = []
    if isinstance(exc, (subprocess.CalledProcessError, subprocess.TimeoutExpired)):
        parts.append(f"cmd: {exc.cmd}")
        if isinstance(exc, subprocess.CalledProcessError):
            parts.append(f"returncode: {exc.returncode}")
        else:
            parts.append(f"timeout: {exc.timeout}s")
        out = _coerce_text(exc.stdout if exc.stdout is not None else getattr(exc, "output", None))
        err = _coerce_text(getattr(exc, "stderr", None))
        if out:
            parts.append("--- stdout ---\n" + out)
        if err:
            parts.append("--- stderr ---\n" + err)
    tb = traceback.format_exc().strip()
    if tb and tb != "NoneType: None":
        parts.append(tb)
    else:
        parts.append(f"{type(exc).__name__}: {exc}")
    full = "\n".join(parts)
    if len(full) > LOG_TAIL_MAX_CHARS:
        return "...(truncated)\n" + full[-LOG_TAIL_MAX_CHARS:]
    return full


def _wire_json_text(payload):
    wire = {k: v for k, v in payload.items() if not k.startswith("_")}
    return json.dumps(wire, separators=(",", ":")) + "\n"


def _enforce_status_byte_budget(payload):
    history = payload.get("history")
    if not isinstance(history, list):
        return
    if len(_wire_json_text(payload).encode("utf-8")) <= STATUS_MAX_JSON_BYTES:
        return
    for row in reversed(history):
        if isinstance(row, dict) and "logTail" in row:
            row.pop("logTail", None)
            if len(_wire_json_text(payload).encode("utf-8")) <= STATUS_MAX_JSON_BYTES:
                return
    while history and len(_wire_json_text(payload).encode("utf-8")) > STATUS_MAX_JSON_BYTES:
        history.pop()


def push_cd_status(payload):
    """Atomically upload `cd_status.json` outside webroot (`0600`) on `SSH_HOST` via stdin.

    Strips private `_`-prefixed keys before upload, enforces `umask 077`, and
    returns `False` (logging a warning) on SSH failure without aborting the poller.
    """
    body = _wire_json_text(payload)
    remote_cmd = (
        "set -euo pipefail; "
        'DATA_PARENT=$(dirname "$(readlink -f public_html 2>/dev/null || echo "${HOME}/public_html")"); '
        'DATA_DIR="${DATA_PARENT}/iron-bastion-data"; '
        '(umask 077 && mkdir -p "${DATA_DIR}"); '
        'umask 077; cat > "${DATA_DIR}/cd_status.json.tmp"; '
        'chmod 600 "${DATA_DIR}/cd_status.json.tmp"; '
        'mv -f "${DATA_DIR}/cd_status.json.tmp" "${DATA_DIR}/cd_status.json"'
    )
    try:
        run(
            [
                "ssh",
                "-o",
                "BatchMode=yes",
                "-o",
                f"ConnectTimeout={SSH_CONNECT_TIMEOUT_SEC}",
                SSH_HOST,
                remote_cmd,
            ],
            capture=True,
            timeout=SSH_PUSH_TIMEOUT_SEC,
            input_text=body,
        )
        return True
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"WARN: unable to push cd_status.json to {SSH_HOST}: {exc}", file=sys.stderr, flush=True)
        return False


def should_send_heartbeat(cache, now_ts):
    """Return `True` if status should be pushed now (never pushed, prior status non-`ok`, or interval elapsed)."""
    last_sent = cache.get("_lastPushEpoch")
    if not isinstance(last_sent, (int, float)):
        return True
    if cache.get("status") != "ok":
        return True
    return (now_ts - float(last_sent)) >= HEARTBEAT_INTERVAL_SEC


def build_status_payload(cache, status, now_dt, latest_run=None, deploy_entry=None, error_info=None):
    """Assemble the `cd_status.json` v1 payload, prepend optional history entry, and enforce byte budget.

    Updates `lastDeploy` only on successful deploys, caps `logTail` inside history rows
    to `HISTORY_LOG_TAIL_MAX_CHARS`, trims history to `HISTORY_MAX`, and sheds older
    tails/rows via `_enforce_status_byte_budget` to stay under `STATUS_MAX_JSON_BYTES`.
    """
    raw_history = cache.get("history") if isinstance(cache.get("history"), list) else []
    history = [dict(row) if isinstance(row, dict) else row for row in raw_history]
    last_deploy = cache.get("lastDeploy")
    if deploy_entry is not None:
        if deploy_entry.get("status") == "ok":
            last_deploy = dict(deploy_entry)
        hist_entry = dict(deploy_entry)
        if isinstance(hist_entry.get("logTail"), str):
            hist_entry["logTail"] = _cap_tail(hist_entry["logTail"], HISTORY_LOG_TAIL_MAX_CHARS)
        history.insert(0, hist_entry)
        history = history[:HISTORY_MAX]
    payload = {
        "schemaVersion": 1,
        "status": status,
        "lastTickUtc": utc_iso(now_dt),
        "poller": collect_poller_meta(),
        "host": collect_host_metrics(),
        "lastDeploy": last_deploy,
        "lastError": error_info
        if error_info is not None
        else (None if status == "ok" else cache.get("lastError")),
        "history": history,
    }
    if latest_run:
        payload["latestGreenRun"] = {
            "runId": str(latest_run.get("id", "")),
            "commitSha": str(latest_run.get("head_sha", "")),
            "updatedAt": str(latest_run.get("updated_at", "")),
        }
    elif isinstance(cache.get("latestGreenRun"), dict):
        payload["latestGreenRun"] = cache["latestGreenRun"]
    _enforce_status_byte_budget(payload)
    return payload


def gh_json(endpoint):
    """Call `gh api <endpoint>` and parse its JSON response."""
    out = run(["gh", "api", endpoint], capture=True).stdout
    return json.loads(out)


def post_commit_status(sha, state, description):
    """Publish a best-effort `o2switch-deploy (RPi4)` commit status on GitHub.

    Truncates `description` to `GH_STATUS_DESC_MAX_CHARS` (margin below GitHub's
    140-char limit) and logs a warning instead of raising on failure.
    """
    try:
        run(
            [
                "gh",
                "api",
                "-X",
                "POST",
                f"repos/{REPO}/statuses/{sha}",
                "-f",
                f"state={state}",
                "-f",
                "context=o2switch-deploy (RPi4)",
                "-f",
                f"description={description[:GH_STATUS_DESC_MAX_CHARS]}",
                "-f",
                f"target_url={BASE_URL}",
            ],
            check=False,
            capture=True,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        print(
            f"WARN: unable to post commit status for {sha[:COMMIT_SHA_SHORT_LEN]}: {exc}",
            file=sys.stderr,
            flush=True,
        )


def find_latest_green_main_run():
    """Return the newest completed green `WORKFLOW_NAME` run on `main`, or `None` if absent."""
    data = gh_json(f"repos/{REPO}/actions/runs?branch=main&status=completed&per_page={GH_RUNS_PER_PAGE}")
    for r in data.get("workflow_runs", []):
        if r.get("name") == WORKFLOW_NAME and r.get("conclusion") == "success":
            return r
    return None


def ensure_repo_at_sha(sha):
    """Shallow-clone (if missing) and force-checkout `REPO_DIR` at the exact commit `sha`.

    Raises:
        RuntimeError: If `git rev-parse HEAD` does not match `sha` after checkout.
    """
    if not (REPO_DIR / ".git").is_dir():
        run(["gh", "repo", "clone", REPO, str(REPO_DIR), "--", "--depth", "1", "--branch", "main"])
    run(["git", "fetch", "--depth", "1", "origin", sha], cwd=REPO_DIR)
    run(["git", "checkout", "--force", sha], cwd=REPO_DIR)
    actual = run(["git", "rev-parse", "HEAD"], cwd=REPO_DIR, capture=True).stdout.strip()
    if actual != sha:
        raise RuntimeError(f"Checkout SHA mismatch: expected {sha}, got {actual}")


def build_version_payload(sha, release_id, deployed_at):
    """Build the `version.json` metadata dict from `package.json` and git commit info."""
    pkg = json.loads((REPO_DIR / "package.json").read_text(encoding="utf-8"))
    commit_date = run(["git", "show", "-s", "--format=%cI", sha], cwd=REPO_DIR, capture=True).stdout.strip()
    try:
        desc = run(["git", "describe", "--tags", "--always"], cwd=REPO_DIR, capture=True).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        desc = sha[:COMMIT_SHA_SHORT_LEN]
    return {
        "name": pkg.get("name", "iron-bastion"),
        "version": pkg.get("version", "0.0.0"),
        "env": "production",
        "releaseId": release_id,
        "deployedAt": deployed_at,
        "commitSha": sha,
        "commitShort": sha[:COMMIT_SHA_SHORT_LEN],
        "commitDate": commit_date,
        "branch": "main",
        "gitDescribe": desc,
        "dirty": False,
    }


def http_status(url):
    """Perform a validated HTTP(S) GET and return `(status_code, body_bytes)`.

    Returns `(error.code, b"")` on `HTTPError` instead of raising so negative
    checks (401/403/405) can be asserted cleanly.

    Raises:
        ValueError: If `url` does not use `http://` or `https://`.
    """
    if not url.startswith(("https://", "http://")):
        raise ValueError(f"Unsupported URL scheme: {url}")
    req = urllib.request.Request(url, method="GET")  # noqa: S310 — scheme validated above
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_SEC) as resp:  # noqa: S310 — scheme validated above
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, b""


def verify_live_http(expected_sha, main_js_path="src/main.js", main_css_path="styles/main.css"):
    """Run post-deploy HTTP smoke & isolation checks against `BASE_URL` and assert `version.json` SHA.

    Verifies both public assets (`200`) and restricted backend/source paths
    (`401`/`403`/`405`).

    Raises:
        RuntimeError: On any unexpected HTTP status or `commitSha` mismatch.
    """
    checks = {
        "index": (BASE_URL, 200),
        "bgm": (f"{BASE_URL}bgm.html", 200),
        "main.js": (f"{BASE_URL}{main_js_path}", 200),
        "main.css": (f"{BASE_URL}{main_css_path}", 200),
        "replay": (f"{BASE_URL}replays/campaign.ibr2", 200),
        "replay_deny": (f"{BASE_URL}api/forbidden.ibr2", 403),
        "gi": (f"{BASE_URL}assets/gi/sectors.gi.bin", 200),
        "docs": (f"{BASE_URL}docs/", 200),
        "docs_st4d": (f"{BASE_URL}docs/data/st4d.telemetry.bin", 200),
        "docs_bench": (f"{BASE_URL}docs/data/benchmarks-history.bin", 200),
        "version": (f"{BASE_URL}version.json", 200),
        "api": (f"{BASE_URL}api/telemetry.php", 405),
        "replays": (f"{BASE_URL}api/replays.php", 401),
        "dash": (f"{BASE_URL}api/dashboard.php", 401),
        "dash.js": (f"{BASE_URL}api/assets/dashboard.js", 200),
        "dash.css": (f"{BASE_URL}api/assets/dashboard.css", 200),
        "wa.css": (f"{BASE_URL}vendor/webawesome/styles/webawesome.css", 200),
        "src": (f"{BASE_URL}api/src/db.php", 403),
        "views": (f"{BASE_URL}api/views/dashboard.php", 403),
        "mig": (f"{BASE_URL}api/migrations/001_initial_schema.sql", 403),
        "runner": (f"{BASE_URL}api/migrate.php", 403),
    }
    summary = []
    for key, (url, want) in checks.items():
        code, body = http_status(url)
        summary.append(f"{key}={code}")
        if code != want:
            raise RuntimeError(f"HTTP check failed for {key}: got {code}, expected {want}")
        if key == "version":
            v = json.loads(body.decode("utf-8"))
            if v.get("commitSha") != expected_sha:
                raise RuntimeError(f"Prod version.json SHA mismatch: {v.get('commitSha')} != {expected_sha}")
    summary_str = ", ".join(summary)
    print(f"Verified -> {BASE_URL} ({summary_str})", flush=True)
    return summary_str


def deploy_run(run_info, stage_ref=None):
    """Atomically download, rsync, migrate, swap, verify, and prune one green CI release.

    Downloads `docs-dist` and `game-dist` artifacts, writes `version.json`, syncs to
    an off-webroot release directory, runs `api/migrate.php up`, swaps the symlink
    atomically (`ln -sfn` + `mv -Tf`), reloads `lsphp`, and runs `verify_live_http`.
    Rolls back the symlink automatically if post-swap HTTP verification fails, then
    prunes old releases (keeping `KEEP_RELEASES`) and asserts legacy `.releases/`
    returns 403/404.

    Args:
        run_info: GitHub Actions run dict containing `id` and `head_sha`.
        stage_ref: Optional mutable dict updated with the active stage name for error reporting.

    Returns:
        Deploy history entry dict recording release metadata, duration, and smoke summary.
    """

    def set_stage(name):
        if stage_ref is not None:
            stage_ref["stage"] = name

    t0 = time.monotonic()
    run_id = str(run_info["id"])
    sha = run_info["head_sha"]
    now = utc_now()
    release_id = now.strftime("%Y%m%dT%H%M%SZ")
    deployed_at = utc_iso(now)
    remote_release = f"{REMOTE_RELEASES_DIR}/{release_id}"
    rel_target = posixpath.relpath(remote_release, posixpath.dirname(REMOTE_PUBLIC_HTML) or ".")
    legacy_webroot_releases = f"{REMOTE_PUBLIC_HTML}.releases"

    print(f"Deploying main@{sha[:COMMIT_SHA_SHORT_LEN]} (CI run {run_id}) -> {remote_release}", flush=True)
    set_stage("git_checkout")
    ensure_repo_at_sha(sha)
    set_stage("ssh_check")
    run(
        [
            "ssh",
            "-o",
            "BatchMode=yes",
            "-o",
            f"ConnectTimeout={SSH_CONNECT_TIMEOUT_SEC}",
            SSH_HOST,
            "true",
        ]
    )

    main_js_path = "src/main.js"
    main_css_path = "styles/main.css"
    version_payload = {}

    with tempfile.TemporaryDirectory(prefix="ib-deploy-") as tmp:
        tmp_path = Path(tmp)
        set_stage("download_artifacts")
        docs_dir = tmp_path / "docs-dist"
        docs_dir.mkdir()
        run(["gh", "run", "download", run_id, "-R", REPO, "-n", "docs-dist", "-D", str(docs_dir)])
        if not (docs_dir / "index.html").is_file():
            raise RuntimeError("Downloaded docs-dist artifact missing index.html")

        game_dir = tmp_path / "game-dist"
        game_dir.mkdir()
        run(["gh", "run", "download", run_id, "-R", REPO, "-n", "game-dist", "-D", str(game_dir)])
        manifest_path = game_dir / "manifest.json"
        if not (game_dir / "index.html").is_file() or not manifest_path.is_file():
            raise RuntimeError("Downloaded game-dist artifact missing index.html or manifest.json")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        main_js_path = manifest["entries"]["mainJs"]
        main_css_path = manifest["entries"]["css"]

        version_payload = build_version_payload(sha, release_id, deployed_at)
        version_file = tmp_path / "version.json"
        version_file.write_text(json.dumps(version_payload, indent=2) + "\n", encoding="utf-8")

        set_stage("rsync")
        run(["ssh", "-o", "BatchMode=yes", SSH_HOST, f"mkdir -p {shlex.quote(remote_release + '/docs')}"])
        run(
            [
                "rsync",
                "-az",
                "--delete",
                f"--bwlimit={RSYNC_BWLIMIT_KBPS}",
                "--exclude=/docs",
                "--exclude=/version.json",
                f"{game_dir}/",
                f"{SSH_HOST}:{remote_release}/",
            ]
        )
        run(
            [
                "rsync",
                "-az",
                "--delete",
                f"--bwlimit={RSYNC_BWLIMIT_KBPS}",
                f"{docs_dir}/",
                f"{SSH_HOST}:{remote_release}/docs/",
            ]
        )
        run(
            [
                "rsync",
                "-az",
                f"--bwlimit={RSYNC_BWLIMIT_KBPS}",
                str(version_file),
                f"{SSH_HOST}:{remote_release}/version.json",
            ]
        )

    set_stage("switch_release")
    prev_link_target = run(
        [
            "ssh",
            "-o",
            "BatchMode=yes",
            SSH_HOST,
            f"if [ -L {shlex.quote(REMOTE_PUBLIC_HTML)} ]; then readlink {shlex.quote(REMOTE_PUBLIC_HTML)}; fi",
        ],
        capture=True,
    ).stdout.strip()

    switch_cmd = (
        f"set -euo pipefail; "
        f'DATA_PARENT=$(dirname "$(readlink -f public_html 2>/dev/null || echo "${{HOME}}/public_html")"); '
        f'(umask 077 && mkdir -p "${{DATA_PARENT}}/iron-bastion-data/replays"); '
        f'chmod 700 "${{DATA_PARENT}}/iron-bastion-data" "${{DATA_PARENT}}/iron-bastion-data/replays" || true; '
        f"if [ -f {shlex.quote(remote_release + '/api/migrate.php')} ]; then "
        f"php {shlex.quote(remote_release + '/api/migrate.php')} up; "
        f"fi; "
        f"touch {shlex.quote(remote_release)}; "
        f"rm -rf {shlex.quote(REMOTE_PUBLIC_HTML + '.next')}; "
        f"ln -sfn {shlex.quote(rel_target)} {shlex.quote(REMOTE_PUBLIC_HTML + '.next')}; "
        f"mv -Tf {shlex.quote(REMOTE_PUBLIC_HTML + '.next')} {shlex.quote(REMOTE_PUBLIC_HTML)}; "
        f'pkill -TERM -u "${{USER}}" lsphp >/dev/null 2>&1 || true'
    )
    run(["ssh", "-o", "BatchMode=yes", SSH_HOST, switch_cmd])
    set_stage("verify_http")
    try:
        smoke_summary = verify_live_http(sha, main_js_path=main_js_path, main_css_path=main_css_path)
    except Exception:
        if prev_link_target and prev_link_target != rel_target:
            print(
                f"Post-swap HTTP check failed — rolling back {rel_target} -> {prev_link_target}",
                file=sys.stderr,
                flush=True,
            )
            rollback_cmd = (
                f"set -euo pipefail; "
                f"rm -rf {shlex.quote(REMOTE_PUBLIC_HTML + '.next')}; "
                f"ln -sfn {shlex.quote(prev_link_target)} {shlex.quote(REMOTE_PUBLIC_HTML + '.next')}; "
                f"mv -Tf {shlex.quote(REMOTE_PUBLIC_HTML + '.next')} {shlex.quote(REMOTE_PUBLIC_HTML)}; "
                f'pkill -TERM -u "${{USER}}" lsphp >/dev/null 2>&1 || true'
            )
            run(["ssh", "-o", "BatchMode=yes", SSH_HOST, rollback_cmd], check=False)
        raise
    set_stage("prune")
    cleanup_legacy = (
        f"; if [ -d {shlex.quote(legacy_webroot_releases)} ]; then rm -rf {shlex.quote(legacy_webroot_releases)}; fi"
        if REMOTE_RELEASES_DIR != legacy_webroot_releases
        else ""
    )
    prune_cmd = (
        f"set -euo pipefail; "
        f"(ls -1dr {shlex.quote(REMOTE_RELEASES_DIR)}/* 2>/dev/null | grep -vxF {shlex.quote(remote_release)} || true) "
        f"| tail -n +{KEEP_RELEASES} | xargs -r rm -rf"
        f"{cleanup_legacy}"
    )
    run(["ssh", "-o", "BatchMode=yes", SSH_HOST, prune_cmd])
    if REMOTE_RELEASES_DIR != legacy_webroot_releases:
        legacy_url = f"{BASE_URL.rstrip('/')}.releases/"
        legacy_code, _ = http_status(legacy_url)
        print(f"Off-webroot check -> {legacy_url} (HTTP {legacy_code})", flush=True)
        if legacy_code not in (403, 404):
            raise RuntimeError(
                f"Legacy webroot releases URL still exposed: {legacy_url} returned HTTP {legacy_code}"
            )
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(sha + "\n", encoding="utf-8")
    post_commit_status(sha, "success", f"Atomic deploy {release_id} verified HTTP 200")
    duration_sec = round(time.monotonic() - t0, 1)
    print(f"Deploy complete: main@{sha[:COMMIT_SHA_SHORT_LEN]} ({release_id}) in {duration_sec}s", flush=True)
    return {
        "releaseId": release_id,
        "version": version_payload.get("version", ""),
        "commitSha": sha,
        "ciRunId": run_id,
        "deployedAtUtc": deployed_at,
        "durationSec": duration_sec,
        "status": "ok",
        "smokeSummary": smoke_summary,
    }


def _emit_status(cache, status, latest_run=None, deploy_entry=None, error_info=None):
    now_dt = utc_now()
    payload = build_status_payload(
        cache,
        status,
        now_dt,
        latest_run=latest_run,
        deploy_entry=deploy_entry,
        error_info=error_info,
    )
    if push_cd_status(payload):
        payload["_lastPushEpoch"] = int(now_dt.timestamp())
    save_status_cache(payload)


def main():
    """Acquire non-blocking flock, poll CI (or send heartbeat), deploy new green SHA, and push status.

    Supports `--force` (redeploy even if `head_sha == last_sha`) and
    `--heartbeat-only` (push current `ok` telemetry without polling GitHub).
    Exits silently if another instance already holds `LOCK_FILE`.
    """
    force = "--force" in sys.argv
    heartbeat_only = "--heartbeat-only" in sys.argv
    LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
    with open(LOCK_FILE, "w") as lf:
        try:
            fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        cache = load_status_cache()
        if heartbeat_only:
            _emit_status(cache, "ok")
            return
        try:
            latest = find_latest_green_main_run()
        except Exception as exc:  # noqa: BLE001 — top-level poll boundary must surface error to dashboard
            print(f"POLL ERROR: {exc}", file=sys.stderr, flush=True)
            _emit_status(
                cache,
                "error",
                error_info={
                    "atUtc": utc_iso(),
                    "commitSha": "",
                    "ciRunId": "",
                    "stage": "github_poll",
                    "message": str(exc)[:ERROR_MESSAGE_MAX_CHARS],
                    "logTail": format_exception_tail(exc),
                },
            )
            sys.exit(1)

        last_sha = STATE_FILE.read_text(encoding="utf-8").strip() if STATE_FILE.is_file() else ""
        if not latest or (not force and latest["head_sha"] == last_sha):
            if should_send_heartbeat(cache, time.time()):
                _emit_status(cache, "ok", latest_run=latest)
            return

        sha = latest["head_sha"]
        run_id = str(latest.get("id", ""))
        stage_ref = {"stage": "init"}
        t0 = time.monotonic()
        try:
            entry = deploy_run(latest, stage_ref=stage_ref)
        except Exception as exc:  # noqa: BLE001 — top-level poller boundary must report failure status
            duration_sec = round(time.monotonic() - t0, 1)
            print(f"DEPLOY ERROR for {sha[:COMMIT_SHA_SHORT_LEN]}: {exc}", file=sys.stderr, flush=True)
            post_commit_status(
                sha,
                "failure",
                f"RPi4 deploy failed at stage={stage_ref['stage']} ({type(exc).__name__})",
            )
            err_msg = str(exc)[:ERROR_MESSAGE_MAX_CHARS]
            log_tail = format_exception_tail(exc)
            _emit_status(
                cache,
                "error",
                latest_run=latest,
                deploy_entry={
                    "releaseId": "",
                    "version": "",
                    "commitSha": sha,
                    "ciRunId": run_id,
                    "deployedAtUtc": utc_iso(),
                    "durationSec": duration_sec,
                    "status": "error",
                    "stage": stage_ref["stage"],
                    "errorMessage": err_msg,
                    "logTail": log_tail,
                },
                error_info={
                    "atUtc": utc_iso(),
                    "commitSha": sha,
                    "ciRunId": run_id,
                    "stage": stage_ref["stage"],
                    "message": err_msg,
                    "logTail": log_tail,
                },
            )
            sys.exit(1)
        _emit_status(cache, "ok", latest_run=latest, deploy_entry=entry)


if __name__ == "__main__":
    main()
