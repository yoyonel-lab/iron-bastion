#!/usr/bin/env bash
# Shared filtering and repomix invocation helpers for core-business repository bundles.

filter_core_files() {
  local f
  sed '/^$/d' |
    grep -E '^(src/|api/|scripts/|tests/|styles/|docs/|\.github/|index\.html$|bgm\.html$|README\.md$|Taskfile\.yml$|eslint\.config\.mjs$|package\.json$|\.prettierrc\.json$|\.htaccess$)' |
    grep -E '(\.(js|mjs|ts|css|html|sh|md|vue|ya?ml|json|php|sql|py)|(^|/)\.htaccess)$' |
    grep -v -E '^(vendor/|api/assets/vendor/|node_modules/|benchmarks/|coverage/|docs/data/|docs/\.vitepress/(dist|cache)/|package-lock\.json$|session\.md$|repomix-.*\.md$|\.git/)' |
    sort -u |
    while IFS= read -r f; do
      [[ -f "$f" ]] && printf '%s\n' "$f"
    done
}

run_repomix_pack() {
  local tmp_out="$1"
  if command -v repomix >/dev/null 2>&1; then
    repomix --stdin --style markdown --no-security-check -o "${tmp_out}"
  else
    npx --no-install repomix --stdin --style markdown --no-security-check -o "${tmp_out}"
  fi
}

resolve_default_diff_base() {
  local requested="${1:-}"
  if [[ -n "${requested}" ]]; then
    echo "${requested}"
    return
  fi
  if git rev-parse --verify --quiet origin/develop >/dev/null 2>&1; then
    echo "origin/develop"
    return
  fi
  local curr_branch
  curr_branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'HEAD')"
  if [[ "${curr_branch}" != "main" ]] && git rev-parse --verify --quiet main >/dev/null 2>&1; then
    echo "main"
    return
  fi
  echo "HEAD"
}
