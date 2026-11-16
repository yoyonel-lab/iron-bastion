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

exec python3 -m http.server "${PORT}" --bind "${HOST}"
