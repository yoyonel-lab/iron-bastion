#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-${TARGET:-}}"

if [[ -n "${TARGET}" ]]; then
  CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER="${CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER:-rust-lld}" \
    cargo build --manifest-path "${ROOT_DIR}/tools/Cargo.toml" --release -p ib-poller --target "${TARGET}"
else
  cargo build --manifest-path "${ROOT_DIR}/tools/Cargo.toml" --release -p ib-poller
fi
