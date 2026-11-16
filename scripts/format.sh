#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-check}"
TARGETS=(src scripts tests styles index.html eslint.config.mjs package.json)

if [[ "${MODE}" == "write" ]]; then
  ./node_modules/.bin/prettier --write "${TARGETS[@]}"
else
  ./node_modules/.bin/prettier --check "${TARGETS[@]}"
fi
