#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-}"
if [[ $# -eq 0 ]]; then
  echo "Usage: $0 <play|gif> ..." >&2
  exit 2
fi
shift

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

case "${MODE}" in
  play)
    CAST_FILE="${1:-docs/public/demos/ibr2-inspector-demo.cast}"
    SPEED="${2:-1}"
    if [[ $# -ge 2 ]]; then
      shift 2
    else
      shift $#
    fi
    if ! command -v asciinema >/dev/null 2>&1; then
      echo "Outil 'asciinema' introuvable -> Installation : brew install asciinema" >&2
      exit 1
    fi
    exec asciinema play -s "${SPEED}" "${CAST_FILE}" "$@"
    ;;
  gif)
    if [[ $# -gt 4 ]]; then
      echo "Usage: $0 gif [cast_out] [gif_out] [cols] [rows]" >&2
      exit 2
    fi
    CAST_OUT="${1:-docs/public/demos/ibr2-inspector-demo.cast}"
    GIF_OUT="${2:-docs/public/demos/ibr2-inspector-demo.gif}"
    COLS="${3:-118}"
    ROWS="${4:-32}"
    if ! command -v agg >/dev/null 2>&1; then
      echo "Outil 'agg' introuvable -> Installation : brew install agg" >&2
      exit 1
    fi
    python3 "${ROOT_DIR}/scripts/record_tui_cast.py" \
      --out "${CAST_OUT}" \
      --file "${ROOT_DIR}/replays/campaign.ibr2" \
      --cols "${COLS}" \
      --rows "${ROWS}"
    exec agg --cols "${COLS}" --rows "${ROWS}" --font-size 14 --theme monokai --idle-time-limit 2.5 "${CAST_OUT}" "${GIF_OUT}"
    ;;
  *)
    echo "Usage: $0 <play|gif> ..." >&2
    exit 2
    ;;
esac
