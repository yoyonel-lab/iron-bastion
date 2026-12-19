#!/usr/bin/env bash
# Unit test runner with per-file 80% coverage gate and OOM isolation.
# Env overrides:
#   TEST_CONCURRENCY=N     Cap Node test runner workers (local default: clamp(floor(nproc/2), 2, 4); CI: Node default).
#   SKIP_SLOW_TESTS=1      Skip heavy integration tests >15s (fast dev loop ONLY; never in test:unit, verify, or CI).
#   SKIP_ST4D=1            Skip st4d.test.mjs (legacy fast loop override).
#   TEST_OOM_CGROUP=0      Disable systemd-run --user --scope cgroup wrapper (default: 1).
#   TEST_MEMORY_MAX=4G     Cgroup MemoryMax cap with MemorySwapMax=0 & OOMPolicy=kill (default: 4G).
#   NODE_OPTIONS=...       Fallback/belt-and-suspenders adds --max-old-space-size=1024 unless already set.
set -euo pipefail

TMP_OUT="$(mktemp)"
trap 'rm -f "$TMP_OUT"' EXIT

if [[ $# -gt 0 ]]; then
  TEST_FILES=("$@")
elif [[ "${SKIP_SLOW_TESTS:-0}" == "1" ]]; then
  mapfile -t TEST_FILES < <(printf '%s\n' tests/*.test.mjs | grep -Ev '/(st4d|build_prod|render_determinism|sector_checkpoint|replays_api)\.test\.mjs$')
elif [[ "${SKIP_ST4D:-0}" == "1" ]]; then
  mapfile -t TEST_FILES < <(printf '%s\n' tests/*.test.mjs | grep -Ev '/(st4d|replays_api)\.test\.mjs$')
else
  mapfile -t TEST_FILES < <(printf '%s\n' tests/*.test.mjs | grep -v '/replays_api\.test\.mjs$')
fi

CONCURRENCY_ARGS=()
EFFECTIVE_CONCURRENCY="node-default"
if [[ -n "${TEST_CONCURRENCY:-}" ]]; then
  CONCURRENCY_ARGS=("--test-concurrency=${TEST_CONCURRENCY}")
  EFFECTIVE_CONCURRENCY="${TEST_CONCURRENCY}"
elif [[ "${CI:-}" != "true" && "${CI:-}" != "1" ]]; then
  NCPU="$(nproc 2>/dev/null || echo 4)"
  HALF=$((NCPU / 2))
  if (( HALF < 2 )); then HALF=2; fi
  if (( HALF > 4 )); then HALF=4; fi
  CONCURRENCY_ARGS=("--test-concurrency=${HALF}")
  EFFECTIVE_CONCURRENCY="${HALF}"
fi

echo "[test:unit] concurrency=${EFFECTIVE_CONCURRENCY} files=${#TEST_FILES[@]} coverage=$([[ "${SKIP_SLOW_TESTS:-0}" == "1" ]] && echo off || echo on)"

COVERAGE_ARGS=()
if [[ "${SKIP_SLOW_TESTS:-0}" != "1" ]]; then
  COVERAGE_ARGS=(
    --experimental-test-coverage
    --test-coverage-include="src/**/*.js"
    --test-coverage-lines=80
    --test-coverage-branches=80
    --test-coverage-functions=80
  )
fi

TEST_CMD=(
  node --test
  "${CONCURRENCY_ARGS[@]}"
  "${COVERAGE_ARGS[@]}"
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

if [[ "${SKIP_SLOW_TESTS:-0}" == "1" ]]; then
  exit 0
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
