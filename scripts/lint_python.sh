#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-check}"
mapfile -d '' PY_FILES < <(find scripts -name '*.py' -type f -print0 | sort -z)

if [[ "${#PY_FILES[@]}" -eq 0 ]]; then
  echo "Aucun script Python à vérifier."
  exit 0
fi

python3 -B -c 'import pathlib, sys; [compile(pathlib.Path(p).read_text(encoding="utf-8"), p, "exec") for p in sys.argv[1:]]' "${PY_FILES[@]}"

RUFF_CMD=()
if command -v ruff >/dev/null 2>&1; then
  RUFF_CMD=(ruff)
elif command -v uvx >/dev/null 2>&1; then
  RUFF_CMD=(uvx --from ruff==0.17.6 ruff)
else
  echo "ERREUR: ruff introuvable (installer ruff ou uv : https://docs.astral.sh/ruff/)" >&2
  exit 1
fi

if [[ "${MODE}" == "fix" ]]; then
  "${RUFF_CMD[@]}" check --fix "${PY_FILES[@]}"
  "${RUFF_CMD[@]}" format "${PY_FILES[@]}"
else
  "${RUFF_CMD[@]}" check "${PY_FILES[@]}"
  "${RUFF_CMD[@]}" format --check "${PY_FILES[@]}"
fi
