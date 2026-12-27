#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FS_TMP=0
BLENDER_PID=""

if [[ "${1:-}" == "--fs-tmp" ]]; then
  FS_TMP=1
  shift
fi

cleanup() {
  if [[ -n "${BLENDER_PID}" ]] && kill -0 "${BLENDER_PID}" 2>/dev/null; then
    kill "${BLENDER_PID}" 2>/dev/null || true
    wait "${BLENDER_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if command -v blender >/dev/null 2>&1; then
  blender "$@" &
elif [[ "${FS_TMP}" -eq 1 ]]; then
  flatpak run --filesystem="${ROOT_DIR}" --filesystem="/tmp" org.blender.Blender "$@" &
else
  flatpak run org.blender.Blender "$@" &
fi
BLENDER_PID=$!

set +e
wait "${BLENDER_PID}"
STATUS=$?
set -e
BLENDER_PID=""
exit "${STATUS}"
