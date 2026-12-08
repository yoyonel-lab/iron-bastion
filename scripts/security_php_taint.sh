#!/usr/bin/env bash
set -euo pipefail

# Run Psalm inter-procedural taint analysis on api/ (target PHP 8.3) via Docker.
# Reports only security taint flows (TaintedSql, TaintedHtml, TaintedShell, TaintedFile, etc.).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PSALM_IMAGE="${PSALM_IMAGE:-ghcr.io/psalm/psalm@sha256:ad4abca53a9ca653a6a6e1fb85c19a376a9f115dd535b1c63bb0c03265b2f94f}"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERREUR: docker requis pour Psalm taint-analysis." >&2
  exit 1
fi

echo "Psalm: analyse taint sécurité sur api/ (PHP 8.3)..."

RAW_JSON="$(docker run --rm --user "$(id -u):$(id -g)" --cap-drop=ALL --security-opt=no-new-privileges -e HOME=/tmp -v "${ROOT_DIR}:/app:ro" -w /app "${PSALM_IMAGE}" \
  psalm --config=scripts/security/psalm.xml --taint-analysis --no-cache --output-format=json 2>/dev/null || true)"

if [[ -z "${RAW_JSON}" ]]; then
  echo "ERREUR: Psalm n'a renvoyé aucune sortie JSON." >&2
  exit 1
fi

printf '%s' "${RAW_JSON}" | node -e '
const items = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const tainted = items.filter((i) => typeof i.type === "string" && i.type.startsWith("Tainted"));
if (tainted.length === 0) {
  console.log("Psalm taint-analysis OK: 0 flux tainté détecté dans api/.");
  process.exit(0);
}
console.log(`Psalm taint-analysis: ${tainted.length} flux taintés détectés :`);
for (const f of tainted) {
  const file = String(f.file_name || "").replace(/^(\.\.\/)+/, "");
  console.log(`  - [${f.type}] ${file}:${f.line_from} — ${f.message}`);
}
process.exit(1);
'
