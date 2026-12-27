#!/usr/bin/env bash
set -euo pipefail

find src -name '*.js' -print0 | xargs -0 -P4 -n1 node --check
find scripts tests -name '*.mjs' -print0 | xargs -0 -P4 -n1 node --check
node ./scripts/check_script_imports.mjs
node ./scripts/check_docker_nonroot.mjs
node ./scripts/check_blind_sleeps.mjs
node ./scripts/audit_taskfile.mjs --check
find scripts -name '*.py' -print0 | xargs -0 -r python3 -B -c 'import pathlib, sys; [compile(pathlib.Path(p).read_text(encoding="utf-8"), p, "exec") for p in sys.argv[1:]]'

for f in build/three.module.js build/three.core.js; do
  test -f "vendor/three/$f"
  if [[ -f "node_modules/three/$f" ]]; then
    cmp -s "vendor/three/$f" "node_modules/three/$f" || {
      echo "ERREUR: vendor/three/$f diverge de node_modules/three/$f" >&2
      exit 1
    }
  fi
done
grep -q 'href="styles/main.css"' index.html
grep -q 'src/main.js' index.html

if grep -rniE --exclude=check.sh "todo|fixme|placeholder" index.html styles src scripts; then
  echo "ERREUR: marqueur TODO/FIXME détecté" >&2
  exit 1
fi

if [[ "${FAST_CHECK:-0}" != "1" ]]; then
  ./scripts/gitleaks_scan.sh auto
fi
node ./scripts/sanitize_docs.mjs --check

if [[ "${FAST_CHECK:-0}" != "1" && "${OFFLINE_AUDIT:-0}" != "1" ]]; then
  THREE_VER=$(node -p "JSON.parse(require('node:fs').readFileSync('package.json','utf8')).devDependencies.three.replace(/^[^0-9]*/, '')")
  curl -sfI "https://cdn.jsdelivr.net/npm/three@${THREE_VER}/build/three.module.js" | head -n 1
  curl -sfI "https://cdn.jsdelivr.net/npm/three@${THREE_VER}/examples/jsm/postprocessing/UnrealBloomPass.js" | head -n 1
fi
