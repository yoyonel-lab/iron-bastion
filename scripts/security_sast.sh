#!/usr/bin/env bash
set -euo pipefail

# Multi-language SAST (JS + PHP) via Opengrep (LGPL-2.1 fork of Semgrep, zero login/telemetry).
# Auto-caches pinned Opengrep binary + opengrep-rules under XDG cache directory.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OPENGREP_VERSION="${OPENGREP_VERSION:-v2.1.0}"
OPENGREP_RULES_SHA="${OPENGREP_RULES_SHA:-f1d2b562b414783763fd02a6ed2736eaed622efa}"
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
      x86_64)
        ARCH_ASSET="opengrep_linux_x86"
        OPENGREP_SHA256="d6a68a84c01a3d8ee933f60847decf1b4d0fd7791a26833b32b95922baf28974"
        ;;
      aarch64|arm64)
        ARCH_ASSET="opengrep_linux_aarch64"
        OPENGREP_SHA256="3abfc87d66f208efd143a1b408d489af934cea7d9968ab1f37dca001f9886092"
        ;;
      *) echo "Architecture non supportée: $(uname -m)" >&2; exit 1 ;;
    esac
    echo "Opengrep: téléchargement ${OPENGREP_VERSION} (${ARCH_ASSET})..."
    curl -fsSL "https://github.com/opengrep/opengrep/releases/download/${OPENGREP_VERSION}/${ARCH_ASSET}" \
      -o "${OPENGREP_BIN}.tmp"
    if [[ "${OPENGREP_VERSION}" == "v2.1.0" ]]; then
      printf '%s  %s\n' "${OPENGREP_SHA256}" "${OPENGREP_BIN}.tmp" | sha256sum -c - >&2
    fi
    chmod +x "${OPENGREP_BIN}.tmp"
    mv "${OPENGREP_BIN}.tmp" "${OPENGREP_BIN}"
  fi
fi

RULES_STAMP="${RULES_DIR}/.pinned_sha"
if [[ ! -d "${RULES_DIR}/javascript/lang/security" ]] || [[ ! -f "${RULES_STAMP}" ]] || [[ "$(cat "${RULES_STAMP}")" != "${OPENGREP_RULES_SHA}" ]]; then
  echo "Opengrep: fetch opengrep/opengrep-rules@${OPENGREP_RULES_SHA:0:12}..." >&2
  rm -rf "${RULES_DIR}"
  mkdir -p "${RULES_DIR}"
  git -C "${RULES_DIR}" init --quiet
  git -C "${RULES_DIR}" remote add origin https://github.com/opengrep/opengrep-rules.git
  git -C "${RULES_DIR}" fetch --depth=1 --quiet origin "${OPENGREP_RULES_SHA}"
  git -C "${RULES_DIR}" checkout --quiet FETCH_HEAD
  printf '%s\n' "${OPENGREP_RULES_SHA}" > "${RULES_STAMP}"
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
