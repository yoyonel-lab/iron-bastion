#!/usr/bin/env python3
"""Zero-RAM-idle atomic o2switch CD poller for Iron Bastion (Raspberry Pi 4 systemd --user timer)."""

import datetime
import fcntl
import json
import os
import posixpath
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
REMOTE_RELEASES_DIR = os.environ.get("IB_CD_REMOTE_RELEASES_DIR", "iron-bastion-releases")
BASE_URL = os.environ.get("IB_CD_BASE_URL", "https://2026-pydbsrt.fr/iron-bastion/")
KEEP_RELEASES = int(os.environ.get("IB_CD_KEEP_RELEASES", "5"))
RSYNC_BWLIMIT_KBPS = os.environ.get("IB_CD_RSYNC_BWLIMIT_KBPS", "20000")

HOME = Path.home()
BASE_DIR = HOME / "iron-bastion-cd"
REPO_DIR = BASE_DIR / "repo"
STATE_DIR = HOME / ".local/state/iron-bastion-cd"
STATE_FILE = STATE_DIR / "last_sha.txt"
_RUNTIME_DIR = os.environ.get("XDG_RUNTIME_DIR", "")
LOCK_FILE = (
    Path(_RUNTIME_DIR) / "iron-bastion-deploy.lock"
    if _RUNTIME_DIR and Path(_RUNTIME_DIR).is_dir()
    else STATE_DIR / "deploy.lock"
)
CMD_TIMEOUT_SEC = int(os.environ.get("IB_CD_CMD_TIMEOUT_SEC", "300"))


def run(cmd, cwd=None, check=True, capture=False, timeout=CMD_TIMEOUT_SEC):
    return subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        check=check,
        text=True,
        timeout=timeout,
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
                f"description={description[:135]}",
                "-f",
                f"target_url={BASE_URL}",
            ],
            check=False,
            capture=True,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"WARN: unable to post commit status for {sha[:7]}: {exc}", file=sys.stderr, flush=True)


def find_latest_green_main_run():
    data = gh_json(f"repos/{REPO}/actions/runs?branch=main&status=completed&per_page=30")
    for r in data.get("workflow_runs", []):
        if r.get("name") == WORKFLOW_NAME and r.get("conclusion") == "success":
            return r
    return None


def ensure_repo_at_sha(sha):
    if not (REPO_DIR / ".git").is_dir():
        run(["gh", "repo", "clone", REPO, str(REPO_DIR), "--", "--depth", "1", "--branch", "main"])
    run(["git", "fetch", "--depth", "1", "origin", sha], cwd=REPO_DIR)
    run(["git", "checkout", "--force", sha], cwd=REPO_DIR)
    actual = run(["git", "rev-parse", "HEAD"], cwd=REPO_DIR, capture=True).stdout.strip()
    if actual != sha:
        raise RuntimeError(f"Checkout SHA mismatch: expected {sha}, got {actual}")


def build_version_payload(sha, release_id, deployed_at):
    pkg = json.loads((REPO_DIR / "package.json").read_text(encoding="utf-8"))
    commit_date = run(["git", "show", "-s", "--format=%cI", sha], cwd=REPO_DIR, capture=True).stdout.strip()
    try:
        desc = run(["git", "describe", "--tags", "--always"], cwd=REPO_DIR, capture=True).stdout.strip()
    except (OSError, subprocess.SubprocessError):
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
    if not url.startswith(("https://", "http://")):
        raise ValueError(f"Unsupported URL scheme: {url}")
    req = urllib.request.Request(url, method="GET")  # noqa: S310 — scheme validated above
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:  # noqa: S310 — scheme validated above
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, b""


def verify_live_http(expected_sha, main_js_path="src/main.js", main_css_path="styles/main.css"):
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
    print(f"Verified -> {BASE_URL} ({', '.join(summary)})", flush=True)


def deploy_run(run_info):
    run_id = str(run_info["id"])
    sha = run_info["head_sha"]
    now = datetime.datetime.now(datetime.timezone.utc)
    release_id = now.strftime("%Y%m%dT%H%M%SZ")
    deployed_at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    remote_release = f"{REMOTE_RELEASES_DIR}/{release_id}"
    rel_target = posixpath.relpath(remote_release, posixpath.dirname(REMOTE_PUBLIC_HTML) or ".")
    legacy_webroot_releases = f"{REMOTE_PUBLIC_HTML}.releases"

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
    try:
        verify_live_http(sha, main_js_path=main_js_path, main_css_path=main_css_path)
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
    print(f"Deploy complete: main@{sha[:7]} ({release_id})", flush=True)


def main():
    force = "--force" in sys.argv
    LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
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
            deploy_run(latest)
        except Exception as exc:  # noqa: BLE001 — top-level poller boundary must report failure status
            print(f"DEPLOY ERROR for {sha[:7]}: {exc}", file=sys.stderr, flush=True)
            post_commit_status(sha, "failure", f"RPi4 deploy error: {exc}")
            sys.exit(1)


if __name__ == "__main__":
    main()
