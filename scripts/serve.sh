#!/usr/bin/env bash
set -euo pipefail

HOST="${1:-127.0.0.1}"
PORT="${2:-8080}"

echo "Serveur Iron Bastion sur http://${HOST}:${PORT}/index.html (Ctrl+C pour arrêter)"
exec python3 -m http.server "${PORT}" --bind "${HOST}"
