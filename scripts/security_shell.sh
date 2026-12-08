#!/usr/bin/env bash
set -euo pipefail

# Audit static quality & security of all repository Bash scripts via ShellCheck.
# Uses local `shellcheck` binary when available, else falls back to Docker.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEVERITY="warning"

for arg in "$@"; do
  case "$arg" in
    --style) SEVERITY="style" ;;
    --info) SEVERITY="info" ;;
    --warning) SEVERITY="warning" ;;
    --error) SEVERITY="error" ;;
    *)
      echo "Usage: $0 [--error|--warning|--info|--style]" >&2
      exit 2
      ;;
  esac
done

mapfile -t SH_FILES < <(cd "$ROOT_DIR" && find scripts -type f -name '*.sh' | sort)

if [[ "${#SH_FILES[@]}" -eq 0 ]]; then
  echo "ShellCheck: aucun script .sh détecté."
  exit 0
fi

echo "ShellCheck: audit de ${#SH_FILES[@]} scripts (severity=${SEVERITY})..."

SHELLCHECK_IMAGE="${SHELLCHECK_IMAGE:-koalaman/shellcheck-alpine@sha256:267bcb337f0fc1ff95b8670ee44fe9bfcb0306a922fadbdf5d54df94a0060ac}"

if command -v shellcheck >/dev/null 2>&1; then
  (cd "$ROOT_DIR" && shellcheck -x -P SCRIPTDIR --severity="${SEVERITY}" "${SH_FILES[@]}")
elif command -v docker >/dev/null 2>&1; then
  docker run --rm --user "$(id -u):$(id -g)" --cap-drop=ALL --security-opt=no-new-privileges -e HOME=/tmp -v "${ROOT_DIR}:/mnt:ro" -w /mnt "${SHELLCHECK_IMAGE}" \
    shellcheck -x -P SCRIPTDIR --severity="${SEVERITY}" "${SH_FILES[@]}"
else
  echo "ERREUR: ni shellcheck ni docker disponible." >&2
  exit 1
fi

echo "ShellCheck OK (${#SH_FILES[@]} scripts vérifiés, 0 alerte >= ${SEVERITY})."
