#!/usr/bin/env bash
# Unified clean-exit launcher for Iron Bastion Blender 5.3.0 Studio (`studio` | `biome` | `workbench`).
# Handles SIGINT/SIGTERM and Blender window close cleanly (exit 0, zero Python/Taskfile tracebacks,
# zero lingering Flatpak Blender or background bridge/HTTP processes).
set -euo pipefail

MODE="${1:-studio}"
shift || true

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
DEV_PORT="${PORT:-8080}"
BRIDGE_PORT="${STUDIO_BRIDGE_PORT:-4174}"

run_blender() {
  if command -v blender >/dev/null 2>&1; then
    blender "$@"
  else
    flatpak run org.blender.Blender "$@"
  fi
}

READY_FIFO=""
BRIDGE_PID=""
SERVE_PID=""
BLENDER_PID=""
_CLEANED=0

cleanup() {
  [ "$_CLEANED" = "1" ] && return 0
  _CLEANED=1
  [ -n "$READY_FIFO" ] && rm -f "$READY_FIFO"
  if [ -n "$BLENDER_PID" ]; then
    kill "$BLENDER_PID" 2>/dev/null || true
  fi
  flatpak kill org.blender.Blender >/dev/null 2>&1 || true
  if [ -n "$BRIDGE_PID" ]; then
    kill "$BRIDGE_PID" 2>/dev/null || true
  fi
  if [ -n "$SERVE_PID" ]; then
    kill "$SERVE_PID" 2>/dev/null || true
  fi
  wait ${BLENDER_PID:+"$BLENDER_PID"} ${BRIDGE_PID:+"$BRIDGE_PID"} ${SERVE_PID:+"$SERVE_PID"} 2>/dev/null || true
}

trap cleanup EXIT
trap 'cleanup; exit 0' INT TERM

start_bridge() {
  local prefix="$1"
  mkdir -p "$ROOT/.cache/studio"
  READY_FIFO="$(mktemp -u "$ROOT/.cache/studio/${prefix}-XXXXXX.fifo")"
  mkfifo "$READY_FIFO"
  STUDIO_TOKEN="${STUDIO_BRIDGE_TOKEN:-$(node -e "console.log(require('crypto').randomBytes(16).toString('hex'))")}"
  STUDIO_BRIDGE_PORT="$BRIDGE_PORT" STUDIO_BRIDGE_TOKEN="$STUDIO_TOKEN" STUDIO_READY_FIFO="$READY_FIFO" \
    node "$ROOT/scripts/studio_bridge.mjs" &
  BRIDGE_PID=$!
}

wait_bridge_ready() {
  local tag="$1"
  local ready_msg
  ready_msg="$(timeout 12 head -n 1 "$READY_FIFO")" || {
    echo "[$tag] ERROR: Studio Bridge readiness timeout on 127.0.0.1:$BRIDGE_PORT" >&2
    exit 1
  }
  case "$ready_msg" in
    OK:*) BRIDGE_PORT="${ready_msg#OK:}" ;;
    *)
      echo "[$tag] ERROR: Studio Bridge failed to bind on 127.0.0.1:$BRIDGE_PORT ($ready_msg). Stop the existing bridge or set STUDIO_BRIDGE_PORT." >&2
      exit 1
      ;;
  esac
}

if [ "$MODE" = "workbench" ]; then
  start_bridge "ready-wb"
  "$ROOT/scripts/serve.sh" 127.0.0.1 "$DEV_PORT" &
  SERVE_PID=$!
  wait_bridge_ready "workbench"
  ENTITY_Q=""
  [ -n "${ENTITY:-}" ] && ENTITY_Q="&entity=${ENTITY}"
  WB_URL="http://127.0.0.1:${DEV_PORT}/?studio=1&workbench=1&studioPort=${BRIDGE_PORT}&studioToken=${STUDIO_TOKEN}${ENTITY_Q}"
  echo "[workbench] Studio Workbench 1-clic prêt : $WB_URL"
  if [ "${NO_OPEN:-0}" != "1" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$WB_URL" >/dev/null 2>&1 &
  fi
  RC=0
  wait "$BRIDGE_PID" || RC=$?
  case "$RC" in
    0|130|137|143) exit 0 ;;
    *) exit "$RC" ;;
  esac
fi

if [ "$MODE" = "biome" ]; then
  export BIOME="${BIOME:-ocean}"
  mkdir -p "$ROOT/.cache/studio"
  BLANK="$ROOT/.cache/studio/biome_blank.blend"
  if [ ! -f "$BLANK" ]; then
    if command -v blender >/dev/null 2>&1; then
      blender --background --factory-startup --python-expr \
        "import bpy; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.wm.save_as_mainfile(filepath='$BLANK')"
    else
      flatpak run --filesystem="$ROOT" org.blender.Blender --background --factory-startup --python-expr \
        "import bpy; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.wm.save_as_mainfile(filepath='$BLANK')"
    fi
  fi
  set -- "$BLANK" "$@"
fi

start_bridge "ready"
if ! (echo >/dev/tcp/127.0.0.1/"$DEV_PORT") 2>/dev/null; then
  "$ROOT/scripts/serve.sh" 127.0.0.1 "$DEV_PORT" &
  SERVE_PID=$!
fi
if [ ! -f "$ROOT/.cache/studio/textures/manifest.json" ]; then
  node "$ROOT/scripts/export_studio_textures.mjs"
fi
wait_bridge_ready "studio"

# Resolve relative file arguments against $ROOT (required for Flatpak CWD /app/blender)
BLENDER_FILES=()
BLENDER_FLAGS=()
for arg in "$@"; do
  if [[ "$arg" != -* && "$arg" != /* && -e "$ROOT/$arg" ]]; then
    BLENDER_FILES+=("$ROOT/$arg")
  elif [[ "$arg" != -* && "$arg" == *.blend ]]; then
    BLENDER_FILES+=("$arg")
  else
    BLENDER_FLAGS+=("$arg")
  fi
done

echo "[studio] Open game with Live-Sync: http://127.0.0.1:${DEV_PORT}/?studio=1&studioPort=${BRIDGE_PORT}&studioToken=${STUDIO_TOKEN}"
echo "[studio] Open 1-Click Workbench:    http://127.0.0.1:${DEV_PORT}/?studio=1&workbench=1&studioPort=${BRIDGE_PORT}&studioToken=${STUDIO_TOKEN}"

CMD_ARGS=()
[ "${#BLENDER_FILES[@]}" -gt 0 ] && CMD_ARGS+=("${BLENDER_FILES[@]}")
CMD_ARGS+=(--python "$ROOT/scripts/blender/studio_boot.py")
[ "${#BLENDER_FLAGS[@]}" -gt 0 ] && CMD_ARGS+=("${BLENDER_FLAGS[@]}")

RC=0
IB_ROOT="$ROOT" IRON_BASTION_REPO_ROOT="$ROOT" IB_AUTO_BIOME="${BIOME:-}" \
  IB_STUDIO_AUTO_CONNECT=1 IB_STUDIO_PORT="$BRIDGE_PORT" IB_STUDIO_TOKEN="$STUDIO_TOKEN" \
  run_blender "${CMD_ARGS[@]}" &
BLENDER_PID=$!
wait "$BLENDER_PID" || RC=$?
BLENDER_PID=""
case "$RC" in
  0|130|137|143) exit 0 ;;
  *) exit "$RC" ;;
esac
