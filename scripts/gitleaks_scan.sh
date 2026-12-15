#!/usr/bin/env bash
# Fast incremental Gitleaks wrapper:
# - Local dev (`auto` / `changed`): scans only modified/untracked files (or HEAD commit if clean) -> < 0.2s
# - CI (`CI=true`) or explicit (`GITLEAKS_FULL=1` / `full` / `dist`): scans full tree with `.gitleaks.toml`
set -euo pipefail

MODE="${1:-auto}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

command -v gitleaks >/dev/null 2>&1 || {
  echo "ERREUR: gitleaks requis pour l'audit secrets & privacy" >&2
  exit 1
}

# Cap Go worker threads locally so background workloads (e.g. video encoding) stay responsive
export GOMAXPROCS="${GITLEAKS_PROCS:-4}"

if [[ "${MODE}" == "auto" ]]; then
  if [[ "${CI:-}" == "true" || "${GITLEAKS_FULL:-0}" == "1" ]]; then
    MODE="full"
  else
    MODE="changed"
  fi
fi

case "${MODE}" in
  full)
    exec gitleaks dir --config .gitleaks.toml --no-banner --redact .
    ;;
  dist)
    (cd "${REPO_ROOT}/docs/.vitepress/dist" && exec gitleaks dir --config "${REPO_ROOT}/.gitleaks.toml" --no-banner --redact .)
    ;;
  changed)
    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "${TMP_DIR}"' EXIT
    COUNT=0
    while IFS= read -r -d '' f; do
      [[ -f "${f}" ]] || continue
      # Skip ignored artifact/vendor/binary/dist paths early before copying
      case "${f}" in
        node_modules/*|.git/*|dist/*|coverage/*|artifacts/*|tools/target/*|vendor/three/*|docs/.vitepress/cache/*|docs/.vitepress/dist/*|benchmarks/benchmarks.sqlite|docs/public/data/*.bin|replays/*.ibr2|replays/*.trace.bin|package-lock.json|repomix-*.md|*/__pycache__/*|__pycache__/*)
          continue
          ;;
        *.png|*.webp|*.jpg|*.jpeg|*.gif|*.ico|*.woff|*.woff2|*.sqlite|*.gz|*.mp4|*.webm|*.pyc|*.pyo)
          continue
          ;;
      esac
      mkdir -p "${TMP_DIR}/$(dirname "${f}")"
      cp -p "${f}" "${TMP_DIR}/${f}"
      COUNT=$((COUNT + 1))
    done < <(
      {
        git diff --name-only -z HEAD 2>/dev/null || true
        git ls-files --others --exclude-standard -z 2>/dev/null || true
      } | awk 'BEGIN{RS="\0"; ORS="\0"} !seen[$0]++'
    )

    if [[ "${COUNT}" -gt 0 ]]; then
      echo "gitleaks (incremental): scanning ${COUNT} modified/untracked file(s)..."
      (cd "${TMP_DIR}" && gitleaks dir --config "${REPO_ROOT}/.gitleaks.toml" --no-banner --redact .)
    else
      echo "gitleaks (incremental): working tree clean, scanning HEAD commit..."
      gitleaks git --log-opts="-1" --config "${REPO_ROOT}/.gitleaks.toml" --no-banner --redact .
    fi
    ;;
  *)
    echo "Usage: $0 [auto|changed|full|dist]" >&2
    exit 2
    ;;
esac
