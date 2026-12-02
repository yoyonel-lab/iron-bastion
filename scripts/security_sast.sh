#!/usr/bin/env bash
set -euo pipefail

# Multi-language SAST (JS + PHP) via Opengrep (LGPL-2.1 fork of Semgrep, zero login/telemetry).
# Auto-caches pinned Opengrep binary + opengrep-rules under XDG cache directory.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OPENGREP_VERSION="${OPENGREP_VERSION:-v2.1.0}"
CACHE_DIR="${XDG_CACHE_HOME:-${HOME}/.cache}/iron-bastion-security"
BIN_DIR="${CACHE_DIR}/bin"
RULES_DIR="${CACHE_DIR}/opengrep-rules"

mkdir -p "${BIN_DIR}"

if command -v opengrep >/dev/null 2>&1; then
  OPENGREP_BIN="$(command -v opengrep)"
else
  OPENGREP_BIN="${BIN_DIR}/opengrep-${OPENGREP_VERSION}"
  if [[ ! -x "${OPENGREP_BIN}" ]]; then
    case "$(uname -m)" in
      x86_64) ARCH_ASSET="opengrep_linux_x86" ;;
      aarch64|arm64) ARCH_ASSET="opengrep_linux_aarch64" ;;
      *) echo "Architecture non supportée: $(uname -m)" >&2; exit 1 ;;
    esac
    echo "Opengrep: téléchargement ${OPENGREP_VERSION} (${ARCH_ASSET})..."
    curl -fsSL "https://github.com/opengrep/opengrep/releases/download/${OPENGREP_VERSION}/${ARCH_ASSET}" \
      -o "${OPENGREP_BIN}.tmp"
    chmod +x "${OPENGREP_BIN}.tmp"
    mv "${OPENGREP_BIN}.tmp" "${OPENGREP_BIN}"
  fi
fi

if [[ ! -d "${RULES_DIR}/javascript/lang/security" ]]; then
  echo "Opengrep: clone superficiel opengrep/opengrep-rules..." >&2
  rm -rf "${RULES_DIR}"
  git clone --depth=1 --quiet https://github.com/opengrep/opengrep-rules.git "${RULES_DIR}"
fi

# Remove 4 generic JS rules that produce false positives on WebGL2 GLSL shaders,
# TypedArray audio buffers, internal FSM dispatch tables, and local CDP/OBS websockets.
rm -f \
  "${RULES_DIR}/javascript/lang/security/html-in-template-string.yaml" \
  "${RULES_DIR}/javascript/lang/security/audit/unsafe-dynamic-method.yaml" \
  "${RULES_DIR}/javascript/lang/security/audit/prototype-pollution/prototype-pollution-assignment.yaml" \
  "${RULES_DIR}/javascript/lang/security/detect-insecure-websocket.yaml"

echo "Opengrep: scan SAST JS + PHP (src/, scripts/, api/)..." >&2
(
  cd "${ROOT_DIR}"
  "${OPENGREP_BIN}" scan \
    --config "${RULES_DIR}/javascript/lang/security" \
    --config "${RULES_DIR}/javascript/browser/security" \
    --config "${RULES_DIR}/php/lang/security" \
    --exclude 'api/assets/vendor' \
    --error \
    "$@" \
    src scripts api
)
