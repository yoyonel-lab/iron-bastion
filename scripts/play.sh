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
if [[ -n "${WINDOW_SIZE:-}" || "${LEGACY_GPU_FLAGS:-0}" == "1" || "${FULLSCREEN:-0}" == "1" ]]; then
  WIN_DIM="${WINDOW_SIZE:-1280x720}"
  WIN_DIM="${WIN_DIM/x/,}"
  EXTRA_ARGS=()
  if [[ "${LEGACY_GPU_FLAGS:-0}" == "1" ]]; then
    CACHE_DIR="${XDG_CACHE_HOME:-${HOME}/.cache}/iron-bastion-legacy-browser"
    mkdir -p "${CACHE_DIR}"
    # Bypass Chromium's Linux Sandy/Ivy Bridge GPU blocklist (prevents software Skia compositor
    # readback that cuts HD 3000 fullscreen FPS in half) in an isolated lightweight profile.
    EXTRA_ARGS+=(
      --ignore-gpu-blocklist
      --use-gl=angle
      --use-angle=gl
      --no-first-run
      --no-default-browser-check
      "--user-data-dir=${CACHE_DIR}"
    )
  fi
  if [[ "${FULLSCREEN:-0}" == "1" ]]; then
    EXTRA_ARGS+=(--start-fullscreen)
  fi
  for BIN in /opt/brave.com/brave/brave google-chrome chromium chromium-browser brave-browser-stable brave-browser; do
    if [[ -x "${BIN}" ]] || command -v "${BIN}" >/dev/null 2>&1; then
      "${BIN}" "${EXTRA_ARGS[@]}" --app="http://${HOST}:${PORT}/${PAGE}" --window-size="${WIN_DIM}" >/dev/null 2>&1 &
      wait "$SRV_PID"
      exit 0
    fi
  done
fi
if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "http://${HOST}:${PORT}/${PAGE}" >/dev/null 2>&1 || true
fi

wait "$SRV_PID"
