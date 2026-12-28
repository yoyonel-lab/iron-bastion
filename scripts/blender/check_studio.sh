#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUN_BLENDER="${ROOT_DIR}/scripts/blender/run_blender.sh"

node --test \
  "${ROOT_DIR}/tests/studio_contracts.test.mjs" \
  "${ROOT_DIR}/tests/studio_bridge.test.mjs" \
  "${ROOT_DIR}/tests/studio_bridge_ui.test.mjs" \
  "${ROOT_DIR}/tests/studio_mesh_override.test.mjs" \
  "${ROOT_DIR}/tests/level_loader.test.mjs" \
  "${ROOT_DIR}/tests/studio_level_bridge.test.mjs" \
  "${ROOT_DIR}/tests/studio_phase15.test.mjs" \
  "${ROOT_DIR}/tests/studio_phase16.test.mjs" \
  "${ROOT_DIR}/tests/biome_phase3.test.mjs" \
  "${ROOT_DIR}/tests/vfx_phase5.test.mjs" \
  "${ROOT_DIR}/tests/ui_phase6.test.mjs" \
  "${ROOT_DIR}/tests/cinematics_phase4.test.mjs"

node "${ROOT_DIR}/scripts/compile_studio_biomes.mjs" --check
node "${ROOT_DIR}/scripts/compile_studio_vfx.mjs" --check
node "${ROOT_DIR}/scripts/compile_ui_tokens.mjs" --check
node "${ROOT_DIR}/scripts/compile_studio_cinematics.mjs" --check
node "${ROOT_DIR}/scripts/bake_cinematics_iso_tracks.mjs" --check

mkdir -p "${ROOT_DIR}/.cache/studio"
READY_DIR="$(mktemp -d "${ROOT_DIR}/.cache/studio/ready-XXXXXX")"
READY_FIFO="${READY_DIR}/ready.fifo"
BRIDGE_LOG="${READY_DIR}/bridge.log"
BRIDGE_PID=""

cleanup() {
  if [[ -n "${BRIDGE_PID}" ]]; then
    kill "${BRIDGE_PID}" 2>/dev/null || true
    wait "${BRIDGE_PID}" 2>/dev/null || true
  fi
  rm -rf "${READY_DIR}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkfifo -m 0600 "${READY_FIFO}"
STUDIO_TOKEN="$(node -e "console.log(require('crypto').randomBytes(16).toString('hex'))")"
STUDIO_BRIDGE_PORT=0 STUDIO_BRIDGE_TOKEN="${STUDIO_TOKEN}" STUDIO_READY_FIFO="${READY_FIFO}" node "${ROOT_DIR}/scripts/studio_bridge.mjs" >/dev/null 2>"${BRIDGE_LOG}" &
BRIDGE_PID=$!

READY_MSG="$(timeout 12 head -n 1 "${READY_FIFO}")" || {
  echo "[studio] Bridge readiness timeout" >&2
  cat "${BRIDGE_LOG}" >&2 || true
  exit 1
}
case "${READY_MSG}" in
  OK:*) BRIDGE_PORT="${READY_MSG#OK:}" ;;
  *)
    echo "[studio] Bridge failed to bind: ${READY_MSG}" >&2
    cat "${BRIDGE_LOG}" >&2 || true
    exit 1
    ;;
esac
if [[ ! "${BRIDGE_PORT}" =~ ^[0-9]+$ ]]; then
  echo "[studio] Invalid bridge port: ${BRIDGE_PORT}" >&2
  cat "${BRIDGE_LOG}" >&2 || true
  exit 1
fi

IB_TEST_BRIDGE_PORT="${BRIDGE_PORT}" STUDIO_BRIDGE_TOKEN="${STUDIO_TOKEN}" "${RUN_BLENDER}" \
  --factory-startup --background --python-exit-code 1 \
  --python "${ROOT_DIR}/tests/blender/test_addon_suite.py"

if ! OUT="$(STUDIO_BRIDGE_PORT=0 bash "${ROOT_DIR}/scripts/studio_launch.sh" studio \
  assets-src/blender/enemies/xfoil.blend \
  --background --python-exit-code 1 \
  --python-expr "import bpy; s=bpy.context.scene; res=bpy.ops.ib_studio.validate_asset(); assert bpy.data.filepath.endswith('xfoil.blend') and s.ib_asset_entity_id=='xfoil' and 'Validation OK' in s.ib_asset_status and any(l.name=='Iron Bastion' for l in bpy.context.preferences.filepaths.asset_libraries); print('BLENDER_STUDIO_SMOKE_OK')" 2>&1)"; then
  echo "${OUT}" >&2
  exit 1
fi

if ! grep -q "BLENDER_STUDIO_SMOKE_OK" <<< "${OUT}"; then
  echo "${OUT}" >&2
  exit 1
fi
! grep -q "Cannot read file" <<< "${OUT}"
! grep -q "has been registered before" <<< "${OUT}"

if ! CINE_OUT="$(NO_OPEN=1 STUDIO_BRIDGE_PORT=0 bash "${ROOT_DIR}/scripts/studio_launch.sh" cinematics \
  --background --python-exit-code 1 \
  --python-expr "import bpy, iron_bastion_studio; s=bpy.context.scene; iron_bastion_studio.ops_cinematics.load_cinematic_sequence(bpy.context, 's1_boss_reveal', s.ib_asset_repo_root, load_stage=True, build_rigs=True, sync_audio=True); assert hasattr(s, 'ib_cinema_seq_id') and hasattr(bpy.types, 'IB_PT_Cinematics') and s.ib_cinema_active_id == 's1_boss_reveal' and len(s.timeline_markers) >= 3; print('BLENDER_CINEMATICS_SMOKE_OK')" 2>&1)"; then
  echo "${CINE_OUT}" >&2
  exit 1
fi

if ! grep -q "BLENDER_CINEMATICS_SMOKE_OK" <<< "${CINE_OUT}"; then
  echo "${CINE_OUT}" >&2
  exit 1
fi
! grep -q "Cannot read file" <<< "${CINE_OUT}"
! grep -q "has been registered before" <<< "${CINE_OUT}"
