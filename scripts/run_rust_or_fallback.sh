#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 4 ]]; then
  echo "Usage: $0 <bin-name> <cargo-pkg> <fallback-runner> <fallback-script> [args...]" >&2
  exit 2
fi

BIN_NAME="$1"
CARGO_PKG="$2"
FALLBACK_RUNNER="$3"
FALLBACK_SCRIPT="$4"
shift 4

if [[ ! "${BIN_NAME}" =~ ^[a-zA-Z0-9._-]+$ ]]; then
  echo "ERREUR: nom de binaire invalide: ${BIN_NAME}" >&2
  exit 2
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_PATH="${ROOT_DIR}/tools/target/release/${BIN_NAME}"
if [[ "${FALLBACK_SCRIPT}" != /* ]]; then
  FALLBACK_SCRIPT="${ROOT_DIR}/${FALLBACK_SCRIPT#./}"
fi

if [[ -f "${BIN_PATH}" && -x "${BIN_PATH}" ]]; then
  exec "${BIN_PATH}" "$@"
elif command -v cargo >/dev/null 2>&1; then
  cargo build --manifest-path "${ROOT_DIR}/tools/Cargo.toml" --release -p "${CARGO_PKG}"
  exec "${BIN_PATH}" "$@"
else
  exec "${FALLBACK_RUNNER}" "${FALLBACK_SCRIPT}" "$@"
fi
