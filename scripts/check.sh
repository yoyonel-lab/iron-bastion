#!/usr/bin/env bash
set -euo pipefail

find src -name '*.js' -print0 | xargs -0 -P4 -n1 node --check
find scripts tests -name '*.mjs' -print0 | xargs -0 -P4 -n1 node --check

test -f vendor/three/build/three.module.js
if [[ -f node_modules/three/build/three.module.js ]]; then
  cmp -s vendor/three/build/three.module.js node_modules/three/build/three.module.js || {
    echo "ERREUR: vendor/three/build/three.module.js diverge de node_modules/three/build/three.module.js" >&2
    exit 1
  }
fi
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
  curl -sfI https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js | head -n 1
  curl -sfI https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/postprocessing/UnrealBloomPass.js | head -n 1
fi
