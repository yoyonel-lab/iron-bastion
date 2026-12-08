#!/usr/bin/env bash
set -euo pipefail

# Audit GitHub Actions workflows & composite actions via zizmor (Rust SAST).
# Uses local `zizmor` binary when available, else falls back to pinned Docker image.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ZIZMOR_IMAGE="${ZIZMOR_IMAGE:-ghcr.io/zizmorcore/zizmor:1.33.1@sha256:ecd3ffe6158de1322e05a044ed43749bee12b1dccb7e1a7859bc6ac4b2a1c516}"

echo "zizmor: audit sécurité CI/CD (.github/)..."

if command -v zizmor >/dev/null 2>&1; then
  (cd "$ROOT_DIR" && zizmor --no-online-audits "$@" .github/)
elif command -v docker >/dev/null 2>&1; then
  docker run --rm --user "$(id -u):$(id -g)" --cap-drop=ALL --security-opt=no-new-privileges -e HOME=/tmp -v "${ROOT_DIR}:/work:ro" -w /work "${ZIZMOR_IMAGE}" \
    --no-online-audits "$@" .github/
else
  echo "ERREUR: ni zizmor ni docker disponible." >&2
  exit 1
fi
