#!/usr/bin/env bash
# Pack branch/worktree diffs and modified core files into an AI-friendly markdown bundle via repomix.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/lib/pack_core.sh"

TARGET_BRANCH="$(resolve_default_diff_base "${1:-}")"
OUTPUT_FILE="${2:-repomix-branch-review.md}"
TMP_HEADER="$(mktemp /tmp/review-header-XXXXXX.md)"
TMP_REPOMIX="$(mktemp /tmp/repomix-XXXXXX.md)"

trap 'rm -f "${TMP_HEADER}" "${TMP_REPOMIX}"' EXIT

echo "Generating core code review bundle comparing working tree against ${TARGET_BRANCH}..."

COMMITTED_FILES="$(git diff --name-only "${TARGET_BRANCH}...HEAD" 2>/dev/null || true)"
WORKTREE_FILES="$(git diff --name-only "${TARGET_BRANCH}" 2>/dev/null || true)"
UNTRACKED_FILES="$(git ls-files --others --exclude-standard 2>/dev/null || true)"

FILES_TO_PACK="$(printf "%s\n%s\n%s" "${COMMITTED_FILES}" "${WORKTREE_FILES}" "${UNTRACKED_FILES}" | filter_core_files || true)"

if [[ -z "${FILES_TO_PACK}" ]]; then
  echo "⚠️ No modified or untracked core files found compared to ${TARGET_BRANCH}." >&2
  echo "💡 Tip: Pass an explicit commit ref (e.g. 'task review:pack -- HEAD~1')." >&2
  exit 1
fi

mapfile -t SOURCE_FILES_ARRAY <<<"${FILES_TO_PACK}"

COMMITS_LOG="$(git log --oneline "${TARGET_BRANCH}...HEAD" 2>/dev/null || true)"
if [[ -z "${COMMITS_LOG}" ]]; then
  COMMITS_LOG="(Working tree uncommitted changes against ${TARGET_BRANCH})"
fi

DIFF_STAT="$(git diff --stat "${TARGET_BRANCH}" -- "${SOURCE_FILES_ARRAY[@]}" 2>/dev/null || true)"
UNIFIED_DIFF="$(git diff "${TARGET_BRANCH}" -- "${SOURCE_FILES_ARRAY[@]}" 2>/dev/null || true)"

cat <<EOF >"${TMP_HEADER}"
# Code Review Bundle: ${TARGET_BRANCH}..working-tree

- **Modified Core Files**: ${#SOURCE_FILES_ARRAY[@]}
- **Scope**: \`src/\`, \`api/\` (excl. \`api/assets/vendor/\`), \`docs/\` (excl. \`docs/data/\`), \`scripts/\`, \`tests/\`, \`styles/\`, \`.github/\`, root entrypoints/configs/\`.htaccess\` (zero \`vendor/\`, \`node_modules/\`, \`benchmarks/\`, \`package-lock.json\`)

## Commits in Range
\`\`\`text
${COMMITS_LOG}
\`\`\`

## Diff Stat
\`\`\`text
${DIFF_STAT}
\`\`\`

## Unified Git Diff
\`\`\`diff
${UNIFIED_DIFF}
\`\`\`

---

# Modified Core Files Full Content (Packed via Repomix)

EOF

echo "${FILES_TO_PACK}" | run_repomix_pack "${TMP_REPOMIX}"
cat "${TMP_HEADER}" "${TMP_REPOMIX}" >"${OUTPUT_FILE}"

echo "✓ Code review bundle generated at: ${OUTPUT_FILE}"
echo "  Modified core files: ${#SOURCE_FILES_ARRAY[@]}"
echo "  Total lines: $(wc -l <"${OUTPUT_FILE}")"
echo "  Total size : $(du -h "${OUTPUT_FILE}" | cut -f1)"
