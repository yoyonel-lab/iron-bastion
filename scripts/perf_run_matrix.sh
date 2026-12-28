#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-adb}"
if [[ $# -gt 0 ]]; then
  shift
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILL_DIR="${ANDROID_PROFILER_DIR:-${HOME:-}/.gemini/config/skills/android-game-profiler}"
ARCHIVE="${ARCHIVE:-0}"
STAGE_MS="${STAGE_MS:-5000}"
UNCAPPED="${UNCAPPED:-0}"

if [[ "${ARCHIVE}" == "1" && ! -f "${SKILL_DIR}/scripts/archive_profile.mjs" ]]; then
  echo "ERREUR: archive_profile.mjs introuvable dans ${SKILL_DIR} (definir ANDROID_PROFILER_DIR)" >&2
  exit 1
fi

case "${MODE}" in
  adb)
    PORT="${PORT:-8080}"
    MATRIX_OUT="${MATRIX_OUT:-/tmp/iron-bastion-v1-latest}"
    if [[ ! -f "${SKILL_DIR}/scripts/adb_profile_run.mjs" ]]; then
      echo "ERREUR: profiler Android introuvable dans ${SKILL_DIR} (definir ANDROID_PROFILER_DIR)" >&2
      exit 1
    fi
    node "${SKILL_DIR}/scripts/adb_profile_run.mjs" \
      --scenario "${ROOT_DIR}/benchmarks/scenarios/iron-bastion-matrix-auto.json" \
      --port "${PORT}" \
      --out-dir "${MATRIX_OUT}" \
      "$@"
    ;;
  desktop)
    MATRIX_OUT="${MATRIX_OUT:-/tmp/iron-bastion-desktop-v1-latest}"
    DESKTOP_ARGS=()
    case "${UNCAPPED}" in
      1 | true | yes) DESKTOP_ARGS+=(--uncapped) ;;
      0 | false | '') ;;
      *)
        echo "ERREUR: UNCAPPED invalide '${UNCAPPED}' (attendu: 0|1|true|false)" >&2
        exit 2
        ;;
    esac
    node "${ROOT_DIR}/scripts/perf_desktop_matrix.mjs" \
      --stage-ms "${STAGE_MS}" \
      --out-dir "${MATRIX_OUT}" \
      "${DESKTOP_ARGS[@]}" \
      "$@"
    ;;
  *)
    echo "Usage: $0 <adb|desktop> [args...]" >&2
    exit 2
    ;;
esac

if [[ "${ARCHIVE}" == "1" ]]; then
  for arg in "$@"; do
    if [[ "${arg}" == "--compare" ]]; then
      exit 0
    fi
  done
  node "${SKILL_DIR}/scripts/archive_profile.mjs" ingest \
    --input "${MATRIX_OUT}" \
    --store "${ROOT_DIR}/benchmarks" \
    --export-docs "${ROOT_DIR}/docs/data/benchmarks-history.json"
  node "${ROOT_DIR}/scripts/sanitize_docs.mjs" --fix
fi
