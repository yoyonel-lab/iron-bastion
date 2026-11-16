#!/usr/bin/env bash
set -euo pipefail

exec ./node_modules/.bin/eslint --max-warnings=0 src scripts tests
