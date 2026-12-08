#!/usr/bin/env bash
set -euo pipefail

# Passive read-only TLS & HTTP security headers audit against production HTTPS URL
# via official drwetter/testssl.sh Docker image (safe on shared hosting o2switch).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TESTSSL_IMAGE="${TESTSSL_IMAGE:-drwetter/testssl.sh:3.2}"

TARGET_URL="${1:-${O2SWITCH_URL:-}}"
if [[ -z "${TARGET_URL}" && -f "${ROOT_DIR}/.env" ]]; then
  TARGET_URL="$(grep -E '^O2SWITCH_URL=' "${ROOT_DIR}/.env" | head -n 1 | cut -d '=' -f 2- | tr -d '"' | tr -d "'")"
fi

if [[ -z "${TARGET_URL}" ]]; then
  echo "Usage: task security:prod:tls -- https://votre-domaine.tld (ou définir O2SWITCH_URL dans .env)" >&2
  exit 2
fi

if [[ ! "${TARGET_URL}" =~ ^https:// ]]; then
  echo "ERREUR: cible HTTPS attendue (reçu: ${TARGET_URL})" >&2
  exit 2
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "ERREUR: docker requis pour testssl.sh." >&2
  exit 1
fi

echo "testssl.sh: audit TLS & headers passif sur ${TARGET_URL}..." >&2
docker run --rm --user "$(id -u):$(id -g)" --cap-drop=ALL --security-opt=no-new-privileges -e HOME=/tmp "${TESTSSL_IMAGE}" \
  --quiet --color 0 --protocols --server-defaults --headers "${TARGET_URL}"
