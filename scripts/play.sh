#!/usr/bin/env bash
set -euo pipefail

HOST="${1:-127.0.0.1}"
PORT="${2:-8080}"
PAGE="${3:-index.html}"
ROOT_DIR="${4:-.}"

./scripts/serve.sh "${HOST}" "${PORT}" "${ROOT_DIR}" >/dev/null 2>&1 &
SRV_PID=$!

trap 'kill "$SRV_PID" 2>/dev/null || true' EXIT
trap 'kill "$SRV_PID" 2>/dev/null || true; exit 0' INT TERM

for _ in $(seq 1 20); do
  if ! kill -0 "$SRV_PID" 2>/dev/null; then
    echo "ERREUR: impossible de démarrer le serveur sur ${HOST}:${PORT} (port déjà occupé ?)" >&2
    exit 1
  fi
  if curl -sf "http://${HOST}:${PORT}/${PAGE}" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

echo "Ouverture de http://${HOST}:${PORT}/${PAGE} (Ctrl+C pour quitter)"
if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "http://${HOST}:${PORT}/${PAGE}" >/dev/null 2>&1 || true
fi

wait "$SRV_PID"
