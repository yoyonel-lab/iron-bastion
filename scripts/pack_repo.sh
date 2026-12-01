#!/usr/bin/env bash
# Pack core project sources, documentation, scripts, styles and tests into an AI-friendly markdown bundle via repomix.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/lib/pack_core.sh"

OUTPUT_FILE="${1:-repomix-repo-full.md}"
TMP_HEADER="$(mktemp /tmp/repo-header-XXXXXX.md)"
TMP_REPOMIX="$(mktemp /tmp/repomix-XXXXXX.md)"

trap 'rm -f "${TMP_HEADER}" "${TMP_REPOMIX}"' EXIT

BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'unknown')"
COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo 'unknown')"
TIMESTAMP="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

echo "Generating core repository bundle for branch '${BRANCH}' (${COMMIT})..."

FILES_TO_PACK="$(
  git ls-files --cached --others --exclude-standard |
    filter_core_files |
    grep -v -E '^(scripts/|docs/\.vitepress/|docs/public/|docs/design/.*\.html$|src/audio/.*BgmData\.js$)'
)"

if [[ -z "${FILES_TO_PACK}" ]]; then
  echo "⚠️ No core project files found to pack." >&2
  exit 1
fi

TOTAL_FILES="$(echo "${FILES_TO_PACK}" | wc -l)"

cat <<EOF >"${TMP_HEADER}"
# Full Core Repository Bundle: iron-bastion

- **Branch**: \`${BRANCH}\`
- **Commit**: \`${COMMIT}\`
- **Generated At**: \`${TIMESTAMP}\`
- **Total Core Files**: ${TOTAL_FILES}

## Included Core Categories
- Engine & Gameplay Modules: \`src/\` (\`core/\`, \`entities/\`, \`gameplay/\`, \`graphics/\`, \`audio/\` excl. \`*BgmData.js\`, \`input/\`, \`ui/\`, \`app/\`)
- Application Entrypoints & Styles: \`index.html\`, \`bgm.html\`, \`styles/\`
- Documentation: \`README.md\`, \`docs/**/*.md\` (excluding \`docs/data/\`, \`docs/public/\`, \`docs/.vitepress/\`)
- Test Suite: \`tests/\`
- Orchestration & Tooling Configs: \`Taskfile.yml\`, \`package.json\`, \`eslint.config.mjs\`, \`.prettierrc.json\`

## Excluded Payloads
- Dependencies & Locks: \`node_modules/\`, \`vendor/\`, \`package-lock.json\`
- Tooling Scripts & Docs Site Runtime: \`scripts/\`, \`docs/.vitepress/\`
- Data, Telemetry, Media & Caches: \`benchmarks/\`, \`docs/data/\`, \`docs/public/\`, \`src/audio/*BgmData.js\`, \`replays/\`, \`assets/\`, \`coverage/\`, images, SQLite files, \`session.md\`

---

EOF

echo "${FILES_TO_PACK}" | run_repomix_pack "${TMP_REPOMIX}"
cat "${TMP_HEADER}" "${TMP_REPOMIX}" >"${OUTPUT_FILE}"

echo "✓ Full core bundle generated at: ${OUTPUT_FILE}"
echo "  Total core files: ${TOTAL_FILES}"
echo "  Total lines: $(wc -l <"${OUTPUT_FILE}")"
echo "  Total size : $(du -h "${OUTPUT_FILE}" | cut -f1)"
