#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
HOST="${1:-127.0.0.1}"
PORT="${2:-8080}"
SERVE_DIR="${3:-${REPO_ROOT}}"
if [[ "${SERVE_DIR}" != /* ]]; then
  SERVE_DIR="${REPO_ROOT}/${SERVE_DIR}"
fi

if [[ "${HOST}" == "0.0.0.0" ]]; then
  echo "Serveur Iron Bastion exposé sur le réseau local (HTTP non sécurisé : Gamepad API / WakeLock indisponibles)."
  node --env-file-if-exists=.env "${SCRIPT_DIR}/qr_urls.mjs" --port "${PORT}"
else
  echo "Serveur Iron Bastion (${SERVE_DIR}) sur http://${HOST}:${PORT}/index.html (Ctrl+C pour arrêter)"
fi

exec python3 - "${PORT}" "${HOST}" "${REPO_ROOT}" "${SERVE_DIR}" <<'PY'
import http.server, json, os, signal, subprocess, sys
from urllib.parse import urlparse

signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))

port, host, repo_root, serve_dir = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
os.chdir(serve_dir)
build_version_script = os.path.join(repo_root, "scripts", "lib", "build_version.mjs")

def build_local_version_bytes():
    try:
        out = subprocess.check_output(
            ["node", build_version_script, "--env", "local"],
            cwd=repo_root,
            stderr=subprocess.DEVNULL,
            timeout=3,
        )
        return out
    except Exception:
        fallback = {
            "name": "iron-bastion",
            "version": "0.0.0",
            "env": "local",
            "releaseId": "local-dev",
            "deployedAt": None,
            "commitSha": "",
            "commitShort": "",
            "commitDate": None,
            "branch": "",
            "gitDescribe": "",
            "dirty": True,
        }
        return (json.dumps(fallback) + "\n").encode("utf-8")

class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def end_headers(self):
        raw_cc = os.environ.get("SERVE_CACHE_CONTROL", "")
        clean_cc = raw_cc.replace("\r", "").replace("\n", "").strip()
        cache_control = clean_cc or "no-store, no-cache, must-revalidate"
        self.send_header("Cache-Control", cache_control)
        super().end_headers()

    def send_version_json(self, include_body=True):
        body = build_local_version_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if include_body:
            self.wfile.write(body)

    def do_HEAD(self):
        if urlparse(self.path).path == "/version.json":
            self.send_version_json(include_body=False)
            return
        super().do_HEAD()

    def do_GET(self):
        if urlparse(self.path).path == "/version.json":
            self.send_version_json(include_body=True)
            return
        super().do_GET()

http.server.ThreadingHTTPServer.allow_reuse_address = True
with http.server.ThreadingHTTPServer((host, port), NoCacheHandler) as httpd:
    actual_port = httpd.server_address[1]
    ready_line = f"READY http://{host}:{actual_port}/\n"
    sys.stdout.write(ready_line)
    sys.stdout.flush()
    ready_fifo = os.environ.get("SERVE_READY_FIFO", "")
    if ready_fifo:
        try:
            fd = os.open(ready_fifo, os.O_WRONLY | os.O_NONBLOCK)
            with os.fdopen(fd, "w", encoding="utf-8") as fifo:
                fifo.write(ready_line)
                fifo.flush()
        except OSError:
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
PY
