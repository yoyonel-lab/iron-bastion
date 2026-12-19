#!/usr/bin/env bash
# SSOT cgroup v2 OOM guard wrapper with portable NODE_OPTIONS fallback.
# Env:
#   OOM_MEMORY_MAX=4G              systemd-run MemoryMax cap (default: 4G).
#   OOM_NODE_MAX_OLD_SPACE_MB=1536 V8 --max-old-space-size fallback/cap (default: 1536).
#   OOM_GUARD=0                    Opt-out bypass: exec command directly without limits.
#   OOM_FORCE_FALLBACK=1           Skip systemd-run probe and use NODE_OPTIONS fallback.
#   OOM_GUARD_ACTIVE=1             Set internally inside active scope to prevent double-nesting.
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "Usage: $0 <command> [args...]" >&2
  exit 2
fi

if [[ "${OOM_GUARD:-1}" == "0" || "${OOM_GUARD_ACTIVE:-0}" == "1" ]]; then
  exec "$@"
fi

MEMORY_MAX="${OOM_MEMORY_MAX:-4G}"
NODE_MAX_MB="${OOM_NODE_MAX_OLD_SPACE_MB:-1536}"

if [[ "${NODE_OPTIONS:-}" != *"--max-old-space-size="* ]]; then
  export NODE_OPTIONS="${NODE_OPTIONS:+${NODE_OPTIONS} }--max-old-space-size=${NODE_MAX_MB}"
fi

if [[ "${OOM_FORCE_FALLBACK:-0}" != "1" ]] \
  && command -v systemd-run >/dev/null 2>&1 \
  && systemd-run --user --scope -p "MemoryMax=${MEMORY_MAX}" -p MemorySwapMax=0 -p OOMPolicy=kill --quiet -- true 2>/dev/null; then
  exec systemd-run --user --scope \
    -p "MemoryMax=${MEMORY_MAX}" \
    -p MemorySwapMax=0 \
    -p OOMPolicy=kill \
    --quiet -- \
    env OOM_GUARD_ACTIVE=1 "$@"
fi

export OOM_GUARD_ACTIVE=1
exec "$@"
