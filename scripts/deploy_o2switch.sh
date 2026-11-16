#!/usr/bin/env bash
# Deploy static ES-module bundle of Iron Bastion to o2switch (Cloud cPanel)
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
REMOTE_PUBLIC_HTML="${REMOTE_PUBLIC_HTML:-public_html/iron-bastion}"
O2SWITCH_URL="${O2SWITCH_URL:-https://2026-pydbsrt.fr/iron-bastion/}"
RSYNC_BWLIMIT_KBPS="${RSYNC_BWLIMIT_KBPS:-20000}"
ACTION="${1:-deploy}"

check_ssh() {
  if ! ssh -o BatchMode=yes -o ConnectTimeout=5 "${O2SWITCH_HOST}" "true" 2>/dev/null; then
    echo "ERROR: Cannot connect to '${O2SWITCH_HOST}' via SSH."
    exit 1
  fi
}

case "${ACTION}" in
  status)
    check_ssh
    # shellcheck disable=SC2029
    ssh "${O2SWITCH_HOST}" "ls -la $(printf '%q' "${REMOTE_PUBLIC_HTML}") 2>/dev/null || echo 'Not deployed yet'"
    if [[ -n "${O2SWITCH_URL}" ]]; then
      code="$(curl -s -o /dev/null -w '%{http_code}' "${O2SWITCH_URL}")"
      echo "HTTP ${O2SWITCH_URL} -> ${code}"
    fi
    ;;
  deploy|dry-run)
    check_ssh
    DRY_FLAG=()
    if [[ "${ACTION}" == "dry-run" ]]; then
      DRY_FLAG=(--dry-run)
    else
      # shellcheck disable=SC2029
      ssh "${O2SWITCH_HOST}" "mkdir -p $(printf '%q' "${REMOTE_PUBLIC_HTML}")"
    fi

    rsync -avz --delete --bwlimit="${RSYNC_BWLIMIT_KBPS}" "${DRY_FLAG[@]}" \
      --include="/index.html" \
      --include="/.htaccess" \
      --include="/styles/" \
      --include="/styles/**" \
      --include="/src/" \
      --include="/src/**" \
      --include="/vendor/" \
      --include="/vendor/**" \
      --exclude="*" \
      "${REPO_ROOT}/" "${O2SWITCH_HOST}:${REMOTE_PUBLIC_HTML}/"

    if [[ "${ACTION}" == "deploy" && -n "${O2SWITCH_URL}" ]]; then
      code_html="$(curl -s -o /dev/null -w '%{http_code}' "${O2SWITCH_URL}")"
      code_js="$(curl -s -o /dev/null -w '%{http_code}' "${O2SWITCH_URL}src/main.js")"
      code_css="$(curl -s -o /dev/null -w '%{http_code}' "${O2SWITCH_URL}styles/main.css")"
      echo "Deployed -> ${O2SWITCH_URL} (index=${code_html}, main.js=${code_js}, main.css=${code_css})"
      [[ "${code_html}" == "200" && "${code_js}" == "200" && "${code_css}" == "200" ]]
    fi
    ;;
  *)
    echo "Usage: $0 {deploy|dry-run|status}"
    exit 1
    ;;
esac
