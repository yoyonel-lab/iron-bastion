#!/usr/bin/env bash
set -euo pipefail

exec node --test \
  --experimental-test-coverage \
  --test-coverage-include="src/**/*.js" \
  --test-coverage-lines=80 \
  --test-coverage-branches=80 \
  --test-coverage-functions=80 \
  tests/*.test.mjs
