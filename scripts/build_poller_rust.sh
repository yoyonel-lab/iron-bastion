#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-${TARGET:-}}"

if [[ -n "${TARGET}" ]]; then
  if [[ ! "${TARGET}" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "ERREUR: cible Rust invalide: ${TARGET}" >&2
    exit 2
  fi
  CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER="${CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER:-rust-lld}" \
    cargo build --manifest-path "${ROOT_DIR}/tools/Cargo.toml" --release -p ib-poller --target="${TARGET}"
else
  cargo build --manifest-path "${ROOT_DIR}/tools/Cargo.toml" --release -p ib-poller
fi
