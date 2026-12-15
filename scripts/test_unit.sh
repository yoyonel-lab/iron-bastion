#!/usr/bin/env bash
# Unit test runner with per-file 80% coverage gate and OOM isolation.
# Env overrides:
#   SKIP_ST4D=1            Skip st4d.test.mjs (used by fast QA loops).
#   TEST_OOM_CGROUP=0      Disable systemd-run --user --scope cgroup wrapper (default: 1).
#   TEST_MEMORY_MAX=4G     Cgroup MemoryMax cap with MemorySwapMax=0 & OOMPolicy=kill (default: 4G).
#   NODE_OPTIONS=...       Fallback/belt-and-suspenders adds --max-old-space-size=1024 unless already set.
set -euo pipefail

TMP_OUT="$(mktemp)"
trap 'rm -f "$TMP_OUT"' EXIT

if [[ $# -gt 0 ]]; then
  TEST_FILES=("$@")
elif [[ "${SKIP_ST4D:-0}" == "1" ]]; then
  mapfile -t TEST_FILES < <(printf '%s\n' tests/*.test.mjs | grep -Ev '/(st4d|replays_api)\.test\.mjs$')
else
  mapfile -t TEST_FILES < <(printf '%s\n' tests/*.test.mjs | grep -v '/replays_api\.test\.mjs$')
fi

TEST_CMD=(
  node --test
  --experimental-test-coverage
  --test-coverage-include="src/**/*.js"
  --test-coverage-lines=80
  --test-coverage-branches=80
  --test-coverage-functions=80
  "${TEST_FILES[@]}"
)
if [[ "${TEST_OOM_CGROUP:-1}" != "0" ]] && command -v systemd-run >/dev/null 2>&1 \
  && systemd-run --user --scope -q -p "MemoryMax=${TEST_MEMORY_MAX:-4G}" -p MemorySwapMax=0 -p OOMPolicy=kill -- true 2>/dev/null; then
  TEST_CMD=(systemd-run --user --scope -q -p "MemoryMax=${TEST_MEMORY_MAX:-4G}" -p MemorySwapMax=0 -p OOMPolicy=kill -- "${TEST_CMD[@]}")
fi
if [[ "${NODE_OPTIONS:-}" != *"--max-old-space-size="* ]]; then
  export NODE_OPTIONS="${NODE_OPTIONS:+${NODE_OPTIONS} }--max-old-space-size=1024"
fi

set +e
"${TEST_CMD[@]}" | tee "$TMP_OUT"
TEST_RC=${PIPESTATUS[0]}
set -e

if [[ $TEST_RC -ne 0 ]]; then
  exit "$TEST_RC"
fi

node -e '
import("node:fs").then((fs) => {
  const lines = fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/);
  let inCov = false;
  const failures = [];
  for (const l of lines) {
    if (l.includes("start of coverage report")) { inCov = true; continue; }
    if (l.includes("end of coverage report")) break;
    if (!inCov) continue;
    const m = l.match(/\|\s*(\d+\.\d+)\s*\|\s*(\d+\.\d+)\s*\|\s*(\d+\.\d+)\s*\|/);
    if (!m) continue;
    const file = l.split("|")[0].replace(/^ℹ\s*/, "").trim();
    if (file === "all files") continue;
    const [linePct, branchPct, funcPct] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (linePct < 80 || branchPct < 80 || funcPct < 80) {
      failures.push(`${file}: line=${linePct}% branch=${branchPct}% func=${funcPct}%`);
    }
  }
  if (failures.length > 0) {
    console.error("Per-file coverage < 80%:\n  " + failures.join("\n  "));
    process.exit(1);
  }
});
' "$TMP_OUT"
