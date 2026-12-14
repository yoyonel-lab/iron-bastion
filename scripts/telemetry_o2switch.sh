#!/usr/bin/env bash
# Pulls Iron Bastion telemetry SQLite snapshot from o2switch or initializes the dashboard token.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ -f "${REPO_ROOT}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${REPO_ROOT}/.env"
  set +a
fi

O2SWITCH_HOST="${O2SWITCH_HOST:-o2switch}"
O2SWITCH_URL="${O2SWITCH_URL:-https://2026-pydbsrt.fr/iron-bastion/}"
O2SWITCH_SSH_CONFIG="${O2SWITCH_SSH_CONFIG:-}"
SSH_CONNECT_TIMEOUT="${SSH_CONNECT_TIMEOUT:-15}"
LOCAL_DB_DIR="${REPO_ROOT}/.telemetry"
LOCAL_DB_PATH="${LOCAL_DB_DIR}/telemetry.sqlite"
ACTION="${1:-pull}"

SSH_CMD=(ssh -o BatchMode=yes -o ConnectTimeout="${SSH_CONNECT_TIMEOUT}")
SCP_CMD=(scp -o BatchMode=yes -o ConnectTimeout="${SSH_CONNECT_TIMEOUT}")
if [[ -n "${O2SWITCH_SSH_CONFIG}" ]]; then
  SSH_CMD+=(-F "${O2SWITCH_SSH_CONFIG}")
  SCP_CMD+=(-F "${O2SWITCH_SSH_CONFIG}")
fi

case "${ACTION}" in
  pull)
    mkdir -p "${LOCAL_DB_DIR}"
    REMOTE_SNAP="\$HOME/iron-bastion-data/.pull-snap-$$.sqlite"
    EXISTS="$("${SSH_CMD[@]}" "${O2SWITCH_HOST}" 'if [ -f "$HOME/iron-bastion-data/telemetry.sqlite" ]; then echo 1; else echo 0; fi')"
    if [[ "${EXISTS}" != "1" ]]; then
      echo "No remote telemetry database yet at \$HOME/iron-bastion-data/telemetry.sqlite" >&2
      exit 1
    fi
    # Safe online WAL snapshot via sqlite3 .backup
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" "sqlite3 \"\$HOME/iron-bastion-data/telemetry.sqlite\" \".backup '${REMOTE_SNAP}'\""
    trap '"${SSH_CMD[@]}" "${O2SWITCH_HOST}" "rm -f ${REMOTE_SNAP}" >/dev/null 2>&1 || true' EXIT
    REMOTE_ABS="$("${SSH_CMD[@]}" "${O2SWITCH_HOST}" "echo ${REMOTE_SNAP}")"
    TMP_LOCAL="${LOCAL_DB_PATH}.pull.$$"
    "${SCP_CMD[@]}" -q "${O2SWITCH_HOST}:${REMOTE_ABS}" "${TMP_LOCAL}"
    rm -f "${LOCAL_DB_PATH}-wal" "${LOCAL_DB_PATH}-shm"
    mv -f "${TMP_LOCAL}" "${LOCAL_DB_PATH}"
    chmod 600 "${LOCAL_DB_PATH}"
    echo "Pulled telemetry snapshot -> .telemetry/telemetry.sqlite ($(wc -c < "${LOCAL_DB_PATH}") bytes)"
    ;;
  pull-replays)
    "${BASH_SOURCE[0]}" pull
    HAS_REPLAYS="$("${SSH_CMD[@]}" "${O2SWITCH_HOST}" 'if [ -d "$HOME/iron-bastion-data/replays" ]; then echo 1; else echo 0; fi')"
    if [[ "${HAS_REPLAYS}" != "1" ]]; then
      echo "No remote replays directory yet at \$HOME/iron-bastion-data/replays" >&2
      exit 0
    fi
    TMP_DIR="${LOCAL_DB_DIR}/replays.pull.$$"
    mkdir -p "${TMP_DIR}"
    chmod 700 "${TMP_DIR}"
    trap 'rm -rf "${TMP_DIR}" >/dev/null 2>&1 || true' EXIT
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" 'tar -C "$HOME/iron-bastion-data" -cf - replays' | tar -C "${TMP_DIR}" -xf -
    rm -rf "${LOCAL_DB_DIR}/replays"
    mv "${TMP_DIR}/replays" "${LOCAL_DB_DIR}/replays"
    chmod -R u+rwX,go-rwx "${LOCAL_DB_DIR}/replays"
    COUNT="$(find "${LOCAL_DB_DIR}/replays" -type f -name '*.ibr2' | wc -l | tr -d ' ')"
    echo "Pulled ${COUNT} replay blob(s) -> .telemetry/replays/"
    ;;
  init-token)
    FLAG="${2:-}"
    RESULT="$("${SSH_CMD[@]}" "${O2SWITCH_HOST}" "
      set -euo pipefail
      umask 077
      mkdir -p \"\$HOME/iron-bastion-data\"
      chmod 700 \"\$HOME/iron-bastion-data\"
      TOK_FILE=\"\$HOME/iron-bastion-data/dashboard.token\"
      CREATED=0
      if [ ! -f \"\${TOK_FILE}\" ] || [ \"${FLAG}\" = \"--rotate\" ]; then
        php -r 'echo bin2hex(random_bytes(24));' > \"\${TOK_FILE}\"
        chmod 600 \"\${TOK_FILE}\"
        CREATED=1
      fi
      echo \"\${CREATED}:\$(cat \"\${TOK_FILE}\")\"
    ")"
    CREATED="${RESULT%%:*}"
    TOKEN="${RESULT#*:}"
    echo "Dashboard URL : ${O2SWITCH_URL}api/dashboard.php"
    if [[ "${CREATED}" == "1" || "${FLAG}" == "--show" ]]; then
      echo "Access Token  : ${TOKEN}"
    else
      echo "Access Token  : ${TOKEN:0:6}…${TOKEN: -4} (hidden; pass --show to print or --rotate to regenerate)"
    fi
    echo "(Stored remotely in \$HOME/iron-bastion-data/dashboard.token, chmod 600)"
    ;;
  migrate-status)
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" 'php public_html/iron-bastion/api/migrate.php status'
    ;;
  migrate)
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" 'php public_html/iron-bastion/api/migrate.php up'
    ;;
  *)
    echo "Usage: $0 {pull|pull-replays|init-token [--rotate]|migrate|migrate-status}" >&2
    exit 1
    ;;
esac
