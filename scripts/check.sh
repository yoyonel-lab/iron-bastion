#!/usr/bin/env bash
set -euo pipefail

find src -name '*.js' -print0 | xargs -0 -P4 -n1 node --check
find scripts tests -name '*.mjs' -print0 | xargs -0 -P4 -n1 node --check

test -f vendor/three/build/three.module.js
grep -q 'href="styles/main.css"' index.html
grep -q 'src/main.js' index.html

if grep -rniE --exclude=check.sh "todo|fixme|placeholder" index.html styles src scripts; then
  echo "ERREUR: marqueur TODO/FIXME détecté" >&2
  exit 1
fi

if [[ "${FAST_CHECK:-0}" != "1" ]]; then
  command -v gitleaks >/dev/null 2>&1 || {
    echo "ERREUR: gitleaks requis pour l'audit secrets & privacy" >&2
    exit 1
  }
  gitleaks dir --config .gitleaks.toml --no-banner --redact .
fi
node ./scripts/sanitize_docs.mjs --check

if [[ "${FAST_CHECK:-0}" != "1" && "${OFFLINE_AUDIT:-0}" != "1" ]]; then
  curl -sfI https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js | head -n 1
  curl -sfI https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/postprocessing/UnrealBloomPass.js | head -n 1
fi
