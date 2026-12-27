#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="${ROOT_DIR}/assets-src/textures"
if [[ ! -d "${SRC_DIR}" ]]; then
  echo "ERREUR: dossier texture introuvable: ${SRC_DIR}" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
ARCHIVE="${TMP_DIR}/assets-src-textures-v1.tar.zst"
SHA_FILE="${ARCHIVE}.sha256"

cleanup() {
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mapfile -t DIRS < <(cd "${SRC_DIR}" && find . -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort)
if [[ "${#DIRS[@]}" -eq 0 ]]; then
  echo "ERREUR: aucun sous-dossier texture trouve dans ${SRC_DIR}" >&2
  exit 1
fi

tar --sort=name --mtime='UTC 2026-01-01' -C "${SRC_DIR}" -cf - -- "${DIRS[@]}" | zstd -19 -T0 -o "${ARCHIVE}"
sha256sum "${ARCHIVE}" | awk '{print $1 "  assets-src-textures-v1.tar.zst"}' > "${SHA_FILE}"
cat "${SHA_FILE}"
gh release upload assets-src-v1 "${ARCHIVE}" "${SHA_FILE}" --clobber
