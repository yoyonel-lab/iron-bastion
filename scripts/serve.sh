#!/usr/bin/env bash
set -euo pipefail

HOST="${1:-127.0.0.1}"
PORT="${2:-8080}"

if [[ "${HOST}" == "0.0.0.0" ]]; then
  echo "Serveur Iron Bastion exposé sur le réseau local (HTTP non sécurisé : Gamepad API / WakeLock indisponibles)."
  node --env-file-if-exists=.env ./scripts/qr_urls.mjs --port "${PORT}"
else
  echo "Serveur Iron Bastion sur http://${HOST}:${PORT}/index.html (Ctrl+C pour arrêter)"
fi

exec python3 - "${PORT}" "${HOST}" <<'PY'
import http.server, sys

class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        super().end_headers()

port, host = int(sys.argv[1]), sys.argv[2]
http.server.ThreadingHTTPServer.allow_reuse_address = True
with http.server.ThreadingHTTPServer((host, port), NoCacheHandler) as httpd:
    httpd.serve_forever()
PY
