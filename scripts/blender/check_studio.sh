#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUN_BLENDER="${ROOT_DIR}/scripts/blender/run_blender.sh"

node --test \
  "${ROOT_DIR}/tests/studio_contracts.test.mjs" \
  "${ROOT_DIR}/tests/studio_bridge.test.mjs" \
  "${ROOT_DIR}/tests/studio_mesh_override.test.mjs" \
  "${ROOT_DIR}/tests/level_loader.test.mjs" \
  "${ROOT_DIR}/tests/studio_level_bridge.test.mjs" \
  "${ROOT_DIR}/tests/studio_phase15.test.mjs" \
  "${ROOT_DIR}/tests/studio_phase16.test.mjs" \
  "${ROOT_DIR}/tests/biome_phase3.test.mjs" \
  "${ROOT_DIR}/tests/vfx_phase5.test.mjs"

node "${ROOT_DIR}/scripts/compile_studio_biomes.mjs" --check
node "${ROOT_DIR}/scripts/compile_studio_vfx.mjs" --check

mkdir -p "${ROOT_DIR}/.cache/studio"
READY_DIR="$(mktemp -d "${ROOT_DIR}/.cache/studio/ready-XXXXXX")"
READY_FIFO="${READY_DIR}/ready.fifo"
BRIDGE_PID=""

cleanup() {
  if [[ -n "${BRIDGE_PID}" ]]; then
    kill "${BRIDGE_PID}" 2>/dev/null || true
    wait "${BRIDGE_PID}" 2>/dev/null || true
  fi
  rm -rf "${READY_DIR}"
  if command -v flatpak >/dev/null 2>&1; then
    flatpak kill org.blender.Blender >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

mkfifo -m 0600 "${READY_FIFO}"
STUDIO_BRIDGE_PORT=0 STUDIO_READY_FIFO="${READY_FIFO}" node "${ROOT_DIR}/scripts/studio_bridge.mjs" >/dev/null 2>&1 &
BRIDGE_PID=$!

READY_MSG="$(timeout 12 head -n 1 "${READY_FIFO}")" || {
  echo "[studio] Bridge readiness timeout" >&2
  exit 1
}
case "${READY_MSG}" in
  OK:*) BRIDGE_PORT="${READY_MSG#OK:}" ;;
  *)
    echo "[studio] Bridge failed to bind: ${READY_MSG}" >&2
    exit 1
    ;;
esac

IB_TEST_BRIDGE_PORT="${BRIDGE_PORT}" "${RUN_BLENDER}" \
  --factory-startup --background --python-exit-code 1 \
  --python "${ROOT_DIR}/tests/blender/test_addon_suite.py"

OUT="$(STUDIO_BRIDGE_PORT=0 bash "${ROOT_DIR}/scripts/studio_launch.sh" studio \
  assets-src/blender/enemies/xfoil.blend \
  --background --python-exit-code 1 \
  --python-expr "import bpy; s=bpy.context.scene; res=bpy.ops.ib_studio.validate_asset(); assert bpy.data.filepath.endswith('xfoil.blend') and s.ib_asset_entity_id=='xfoil' and 'Validation OK' in s.ib_asset_status and any(l.name=='Iron Bastion' for l in bpy.context.preferences.filepaths.asset_libraries); print('BLENDER_STUDIO_SMOKE_OK')" 2>&1)"

grep -q "BLENDER_STUDIO_SMOKE_OK" <<< "${OUT}"
! grep -q "Cannot read file" <<< "${OUT}"
! grep -q "has been registered before" <<< "${OUT}"
