#!/usr/bin/env python3
"""Zero-RAM-idle atomic o2switch CD poller for Iron Bastion (Raspberry Pi 4 systemd --user timer)."""
import datetime
import fcntl
import hashlib
import json
import os
import shlex
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

REPO = os.environ.get("IB_CD_REPO", "yoyonel-lab/iron-bastion")
WORKFLOW_NAME = os.environ.get("IB_CD_WORKFLOW", "ci-cd")
SSH_HOST = os.environ.get("IB_CD_SSH_HOST", "o2switch")
REMOTE_PUBLIC_HTML = os.environ.get("IB_CD_REMOTE_PUBLIC_HTML", "public_html/iron-bastion")
REMOTE_RELEASES_DIR = f"{REMOTE_PUBLIC_HTML}.releases"
BASE_URL = os.environ.get("IB_CD_BASE_URL", "https://2026-pydbsrt.fr/iron-bastion/")
KEEP_RELEASES = int(os.environ.get("IB_CD_KEEP_RELEASES", "5"))
RSYNC_BWLIMIT_KBPS = os.environ.get("IB_CD_RSYNC_BWLIMIT_KBPS", "20000")

HOME = Path.home()
BASE_DIR = HOME / "iron-bastion-cd"
REPO_DIR = BASE_DIR / "repo"
STATE_FILE = HOME / ".local/state/iron-bastion-cd/last_sha.txt"
LOCK_FILE = Path("/tmp/iron-bastion-deploy.lock")


def run(cmd, cwd=None, check=True, capture=False):
    return subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        check=check,
        text=True,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.PIPE if capture else None,
    )


def gh_json(endpoint):
    out = run(["gh", "api", endpoint], capture=True).stdout
    return json.loads(out)


def post_commit_status(sha, state, description):
    try:
        run(
            [
                "gh", "api", "-X", "POST", f"repos/{REPO}/statuses/{sha}",
                "-f", f"state={state}",
                "-f", "context=o2switch-deploy (RPi4)",
                "-f", f"description={description[:135]}",
                "-f", f"target_url={BASE_URL}",
            ],
            check=False,
            capture=True,
        )
    except Exception:
        pass


def find_latest_green_main_run():
    data = gh_json(f"repos/{REPO}/actions/runs?branch=main&status=completed&per_page=10")
    for r in data.get("workflow_runs", []):
        if r.get("name") == WORKFLOW_NAME and r.get("conclusion") == "success":
            return r
    return None


def ensure_repo_at_sha(sha):
    if not (REPO_DIR / ".git").is_dir():
        run(["gh", "repo", "clone", REPO, str(REPO_DIR), "--", "--depth", "1", "--branch", "main"])
    else:
        current = run(["git", "rev-parse", "HEAD"], cwd=REPO_DIR, check=False, capture=True)
        if current.returncode == 0 and current.stdout.strip() == sha:
            return
    run(["git", "fetch", "--depth", "1", "origin", sha], cwd=REPO_DIR)
    run(["git", "checkout", "--force", sha], cwd=REPO_DIR)
    actual = run(["git", "rev-parse", "HEAD"], cwd=REPO_DIR, capture=True).stdout.strip()
    if actual != sha:
        raise RuntimeError(f"Checkout SHA mismatch: expected {sha}, got {actual}")


def maybe_self_update(lock_file=None, current_script=None, repo_script=None, exec_fn=os.execv):
    """Atomically sync the installed poller from the CI-green repo checkout and re-exec once."""
    if os.environ.get("IB_CD_REEXEC") == "1":
        return False
    dst = Path(current_script or __file__).resolve()
    src = Path(repo_script or (REPO_DIR / "scripts/rpi4_deploy_poller.py")).resolve()
    if not src.is_file() or not dst.is_file() or src == dst:
        return False
    src_bytes = src.read_bytes()
    if hashlib.sha256(src_bytes).digest() == hashlib.sha256(dst.read_bytes()).digest():
        return False
    compile(src_bytes, str(src), "exec")
    tmp_fd, tmp_name = tempfile.mkstemp(prefix=".deploy_poller.", suffix=".tmp", dir=str(dst.parent))
    try:
        with os.fdopen(tmp_fd, "wb") as tmp_f:
            tmp_f.write(src_bytes)
            tmp_f.flush()
            os.fsync(tmp_f.fileno())
        os.chmod(tmp_name, 0o755)
        os.replace(tmp_name, dst)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    print(f"Poller self-updated ({dst.name}) from CI-green checkout; re-executing...", flush=True)
    os.environ["IB_CD_REEXEC"] = "1"
    if lock_file is not None:
        try:
            fcntl.flock(lock_file, fcntl.LOCK_UN)
            lock_file.close()
        except OSError:
            pass
    exec_fn(sys.executable, [sys.executable, str(dst), *sys.argv[1:]])
    return True


def build_version_payload(sha, release_id, deployed_at):
    pkg = json.loads((REPO_DIR / "package.json").read_text(encoding="utf-8"))
    commit_date = run(["git", "show", "-s", "--format=%cI", sha], cwd=REPO_DIR, capture=True).stdout.strip()
    try:
        desc = run(["git", "describe", "--tags", "--always"], cwd=REPO_DIR, capture=True).stdout.strip()
    except Exception:
        desc = sha[:7]
    return {
        "name": pkg.get("name", "iron-bastion"),
        "version": pkg.get("version", "0.0.0"),
        "env": "production",
        "releaseId": release_id,
        "deployedAt": deployed_at,
        "commitSha": sha,
        "commitShort": sha[:7],
        "commitDate": commit_date,
        "branch": "main",
        "gitDescribe": desc,
        "dirty": False,
    }


def http_status(url):
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, b""


def verify_live_http(expected_sha, main_js_path="src/main.js", main_css_path="styles/main.css"):
    checks = {
        "index": (BASE_URL, 200),
        "bgm": (f"{BASE_URL}bgm.html", 200),
        "main.js": (f"{BASE_URL}{main_js_path}", 200),
        "main.css": (f"{BASE_URL}{main_css_path}", 200),
        "replay": (f"{BASE_URL}replays/campaign.replay.json", 200),
        "gi": (f"{BASE_URL}assets/gi/sectors.gi.bin", 200),
        "docs": (f"{BASE_URL}docs/", 200),
        "version": (f"{BASE_URL}version.json", 200),
        "api": (f"{BASE_URL}api/telemetry.php", 405),
        "src": (f"{BASE_URL}api/src/db.php", 403),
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
    print(f"Verified -> {BASE_URL} ({', '.join(summary)})", flush=True)


def deploy_run(run_info):
    run_id = str(run_info["id"])
    sha = run_info["head_sha"]
    now = datetime.datetime.now(datetime.timezone.utc)
    release_id = now.strftime("%Y%m%dT%H%M%SZ")
    deployed_at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    remote_release = f"{REMOTE_RELEASES_DIR}/{release_id}"
    rel_target = f"{Path(REMOTE_RELEASES_DIR).name}/{release_id}"

    print(f"Deploying main@{sha[:7]} (CI run {run_id}) -> {remote_release}", flush=True)
    ensure_repo_at_sha(sha)
    run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", SSH_HOST, "true"])

    main_js_path = "src/main.js"
    main_css_path = "styles/main.css"

    with tempfile.TemporaryDirectory(prefix="ib-deploy-") as tmp:
        tmp_path = Path(tmp)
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

        version_file = tmp_path / "version.json"
        version_file.write_text(
            json.dumps(build_version_payload(sha, release_id, deployed_at), indent=2) + "\n",
            encoding="utf-8",
        )

        run(["ssh", "-o", "BatchMode=yes", SSH_HOST, f"mkdir -p {shlex.quote(remote_release + '/docs')}"])

        run([
            "rsync", "-az", "--delete", f"--bwlimit={RSYNC_BWLIMIT_KBPS}",
            "--exclude=/docs", "--exclude=/version.json",
            f"{game_dir}/", f"{SSH_HOST}:{remote_release}/",
        ])
        run([
            "rsync", "-az", "--delete", f"--bwlimit={RSYNC_BWLIMIT_KBPS}",
            f"{docs_dir}/", f"{SSH_HOST}:{remote_release}/docs/",
        ])
        run([
            "rsync", "-az", f"--bwlimit={RSYNC_BWLIMIT_KBPS}",
            str(version_file), f"{SSH_HOST}:{remote_release}/version.json",
        ])

    switch_cmd = (
        f"set -e; "
        f"ln -sfn {shlex.quote(rel_target)} {shlex.quote(REMOTE_PUBLIC_HTML + '.next')}; "
        f"mv -Tf {shlex.quote(REMOTE_PUBLIC_HTML + '.next')} {shlex.quote(REMOTE_PUBLIC_HTML)}; "
        f"ls -1dt {shlex.quote(REMOTE_RELEASES_DIR)}/* 2>/dev/null | tail -n +{KEEP_RELEASES + 1} | xargs -r rm -rf"
    )
    run(["ssh", "-o", "BatchMode=yes", SSH_HOST, switch_cmd])
    verify_live_http(sha, main_js_path=main_js_path, main_css_path=main_css_path)
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(sha + "\n", encoding="utf-8")
    post_commit_status(sha, "success", f"Atomic deploy {release_id} verified HTTP 200")
    print(f"Deploy complete: main@{sha[:7]} ({release_id})", flush=True)


def main():
    force = "--force" in sys.argv
    with open(LOCK_FILE, "w") as lf:
        try:
            fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        latest = find_latest_green_main_run()
        if not latest:
            return
        sha = latest["head_sha"]
        last_sha = STATE_FILE.read_text(encoding="utf-8").strip() if STATE_FILE.is_file() else ""
        if not force and sha == last_sha:
            return
        try:
            ensure_repo_at_sha(sha)
            maybe_self_update(lock_file=lf)
            deploy_run(latest)
        except Exception as exc:
            print(f"DEPLOY ERROR for {sha[:7]}: {exc}", file=sys.stderr, flush=True)
            post_commit_status(sha, "failure", f"RPi4 deploy error: {exc}")
            sys.exit(1)


if __name__ == "__main__":
    main()
