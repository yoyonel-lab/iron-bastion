#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FS_TMP=0

if [[ "${1:-}" == "--fs-tmp" ]]; then
  FS_TMP=1
  shift
fi

cleanup() {
  if ! command -v blender >/dev/null 2>&1 && command -v flatpak >/dev/null 2>&1; then
    flatpak kill org.blender.Blender >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if command -v blender >/dev/null 2>&1; then
  blender "$@"
elif [[ "${FS_TMP}" -eq 1 ]]; then
  flatpak run --filesystem="${ROOT_DIR}" --filesystem="/tmp" org.blender.Blender "$@"
else
  flatpak run org.blender.Blender "$@"
fi
