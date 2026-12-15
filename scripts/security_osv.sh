#!/usr/bin/env bash
set -euo pipefail

# Scan full dependency lockfiles (package-lock.json, tools/Cargo.lock) & GitHub Actions against Google OSV / RUSTSEC.
# Uses local `osv-scanner` when available, else falls back to official Docker image.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OSV_IMAGE="${OSV_IMAGE:-ghcr.io/google/osv-scanner@sha256:a70ffffc2bfd33482953e5d6b64c6fcdb30239717a07b0f0d3ab2859ce3e4cde}"

if [[ "${OFFLINE_AUDIT:-0}" == "1" ]]; then
  echo "OFFLINE_AUDIT=1: skip osv-scanner." >&2
  exit 0
fi

echo "osv-scanner: audit SCA complet (package-lock.json, tools/Cargo.lock + .github/)..." >&2

if command -v osv-scanner >/dev/null 2>&1; then
  (cd "${ROOT_DIR}" && osv-scanner scan source -r . "$@")
elif command -v docker >/dev/null 2>&1; then
  docker run --rm --user "$(id -u):$(id -g)" --cap-drop=ALL --security-opt=no-new-privileges -e HOME=/tmp -v "${ROOT_DIR}:/src:ro" -w /src "${OSV_IMAGE}" \
    scan source -r /src "$@"
else
  echo "ERREUR: ni osv-scanner ni docker disponible." >&2
  exit 1
fi
