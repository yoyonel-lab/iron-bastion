#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${1:-127.0.0.1}"
PORT="${2:-8080}"
PAGE="${3:-index.html}"
ROOT_DIR="${4:-.}"

READY_FIFO="$(mktemp -u "${TMPDIR:-/tmp}/ib-play-ready-XXXXXX.fifo")"
mkfifo "$READY_FIFO"
SRV_PID=""

cleanup() {
  rm -f "$READY_FIFO"
  if [[ -n "$SRV_PID" ]]; then
    kill "$SRV_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'cleanup; exit 0' INT TERM

(
  ec=0
  SERVE_READY_FIFO="$READY_FIFO" "${SCRIPT_DIR}/serve.sh" "${HOST}" "${PORT}" "${ROOT_DIR}" >/dev/null 2>&1 &
  child=$!
  trap 'kill "$child" 2>/dev/null || true' TERM INT
  wait "$child" || ec=$?
  if [[ -p "$READY_FIFO" ]]; then
    printf 'EXIT %d\n' "$ec" > "$READY_FIFO" 2>/dev/null || true
  fi
  exit "$ec"
) &
SRV_PID=$!

READY_MSG="$(timeout 10 head -n 1 "$READY_FIFO" || true)"
rm -f "$READY_FIFO"
if [[ "$READY_MSG" != READY* ]]; then
  echo "ERREUR: impossible de démarrer le serveur sur ${HOST}:${PORT} (port déjà occupé ?)" >&2
  exit 1
fi

echo "Ouverture de http://${HOST}:${PORT}/${PAGE} (Ctrl+C pour quitter)"
if [[ "${PLAY_NO_OPEN:-0}" != "1" ]] && command -v xdg-open >/dev/null 2>&1; then
  xdg-open "http://${HOST}:${PORT}/${PAGE}" >/dev/null 2>&1 || true
fi

wait "$SRV_PID"
