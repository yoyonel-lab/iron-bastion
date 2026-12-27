#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${1:-127.0.0.1}"
PORT="${2:-8080}"
MODE="${3:-ao}"
VAL="${4:-${VAL:-${SUB_MODE:-}}}"
if [[ -n "${VAL}" && ! "${VAL}" =~ ^[a-zA-Z0-9._-]+$ ]]; then
  echo "ERREUR: VAL invalide: ${VAL}" >&2
  exit 2
fi

case "${MODE}" in
  ao)
    QUERY="index.html?aoDebug=1"
    ;;
  aa)
    QUERY="index.html?aaDebug=${VAL:-split}"
    ;;
  shadows)
    QUERY="index.html?shadowDebug=1"
    ;;
  water-reflections)
    QUERY="index.html?waterReflDebug=1"
    ;;
  ship-reflections)
    QUERY="index.html?shipReflDebug=${VAL:-3}"
    ;;
  clouds)
    QUERY="index.html?cloudDebug=${VAL:-2}"
    ;;
  water-shadows)
    TARGET="${TARGET:-campaign}"
    ANALYSIS="${ANALYSIS:-0}"
    if [[ ! "${TARGET}" =~ ^[a-zA-Z0-9._-]+$ ]]; then
      echo "ERREUR: TARGET invalide: ${TARGET}" >&2
      exit 2
    fi
    if [[ ! "${ANALYSIS}" =~ ^[01]$ ]]; then
      echo "ERREUR: ANALYSIS invalide (0|1): ${ANALYSIS}" >&2
      exit 2
    fi
    QUERY="index.html?replay=replays/${TARGET}.ibr2&analysis=${ANALYSIS}&shadowDebug=1"
    ;;
  water-penetration)
    QUERY="index.html?waterPenDebug=1"
    ;;
  shadow-debug)
    QUERY="index.html?shadowInspector=1&noattract=1"
    ;;
  gi)
    QUERY="index.html?giDebug=1"
    ;;
  gi-debug)
    QUERY="index.html?giInspector=1&noattract=1"
    ;;
  reveal)
    LEVEL="${VAL:-${LEVEL:-1}}"
    if [[ ! "${LEVEL}" =~ ^[123]$ ]]; then
      echo "ERREUR: LEVEL invalide (1|2|3): ${LEVEL}" >&2
      exit 2
    fi
    QUERY="index.html?reveal=${LEVEL}"
    ;;
  v2)
    QUERY="index.html?demo=v2-rail3d&st4d=1&noattract=1"
    ;;
  *)
    echo "Usage: $0 <host> <port> <ao|aa|shadows|water-reflections|ship-reflections|clouds|water-shadows|water-penetration|shadow-debug|gi|gi-debug|reveal|v2> [value]" >&2
    exit 2
    ;;
esac

exec "${SCRIPT_DIR}/play.sh" "${HOST}" "${PORT}" "${QUERY}"
