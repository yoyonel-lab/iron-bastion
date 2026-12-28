#!/usr/bin/env bash
# Unified clean-exit launcher for Iron Bastion Blender 5.3.0 Studio (`studio` | `biome` | `workbench` | `fx` | `ui`).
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

READY_DIR=""
READY_FIFO=""
BRIDGE_PID=""
SERVE_PID=""
BLENDER_PID=""
_CLEANED=0

cleanup() {
  [ "$_CLEANED" = "1" ] && return 0
  _CLEANED=1
  [ -n "$READY_DIR" ] && rm -rf "$READY_DIR"
  if [ -n "$BLENDER_PID" ]; then
    kill "$BLENDER_PID" 2>/dev/null || true
  fi
  flatpak kill org.blender.Blender >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6; do
    grep -qi blender <<< "$(flatpak ps 2>/dev/null || true)" || break
    sleep 0.2 # sleep-allow: blender-job-poll (wait Flatpak bwrap container reap)
  done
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
  READY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ib-studio-${prefix}.XXXXXX")"
  READY_FIFO="${READY_DIR}/ready.fifo"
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

ensure_blank_blend() {
  local blank_path="$1"
  if [ ! -f "$blank_path" ]; then
    if command -v blender >/dev/null 2>&1; then
      IB_OUT_BLEND="$blank_path" blender --background --factory-startup --python-expr \
        "import os, bpy; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.wm.save_as_mainfile(filepath=os.environ['IB_OUT_BLEND'])"
    else
      IB_OUT_BLEND="$blank_path" flatpak run --filesystem="$ROOT" org.blender.Blender --background --factory-startup --python-expr \
        "import os, bpy; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.wm.save_as_mainfile(filepath=os.environ['IB_OUT_BLEND'])"
    fi
  fi
}

if [ "$MODE" = "biome" ]; then
  export BIOME="${BIOME:-ocean}"
  mkdir -p "$ROOT/.cache/studio"
  BLANK="$ROOT/.cache/studio/${MODE}_blank.blend"
  ensure_blank_blend "$BLANK"
  set -- "$BLANK" "$@"
elif [ "$MODE" = "fx" ]; then
  export IB_AUTO_FX="1"
  mkdir -p "$ROOT/.cache/studio"
  FX_STAGE="$ROOT/.cache/studio/fx_stage.blend"
  ARWING_SRC="$ROOT/assets-src/blender/ships/arwing_mk4.blend"
  if [ -f "$ARWING_SRC" ]; then
    cp "$ARWING_SRC" "$FX_STAGE"
  elif [ ! -f "$FX_STAGE" ]; then
    if command -v blender >/dev/null 2>&1; then
      IB_OUT_BLEND="$FX_STAGE" blender --background --factory-startup --python-expr \
        "import os, bpy; bpy.ops.wm.save_as_mainfile(filepath=os.environ['IB_OUT_BLEND'])"
    else
      IB_OUT_BLEND="$FX_STAGE" flatpak run --filesystem="$ROOT" org.blender.Blender --background --factory-startup --python-expr \
        "import os, bpy; bpy.ops.wm.save_as_mainfile(filepath=os.environ['IB_OUT_BLEND'])"
    fi
  fi
  set -- "$FX_STAGE" "$@"
elif [ "$MODE" = "ui" ]; then
  export IB_AUTO_UI="1"
  mkdir -p "$ROOT/.cache/studio"
  BLANK="$ROOT/.cache/studio/ui_blank.blend"
  ensure_blank_blend "$BLANK"
  set -- "$BLANK" "$@"
elif [ "$MODE" = "cinematics" ]; then
  export IB_AUTO_CINEMATICS="1"
  mkdir -p "$ROOT/.cache/studio"
  BLANK="$ROOT/.cache/studio/cinematics_blank.blend"
  ensure_blank_blend "$BLANK"
  set -- "$BLANK" "$@"
fi

start_bridge "ready"
HTTP_READY=0
if (echo >/dev/tcp/127.0.0.1/"$DEV_PORT") 2>/dev/null; then
  HTTP_READY=1
else
  "$ROOT/scripts/serve.sh" 127.0.0.1 "$DEV_PORT" &
  SERVE_PID=$!
  for _ in $(seq 1 40); do
    if (echo >/dev/tcp/127.0.0.1/"$DEV_PORT") 2>/dev/null; then
      HTTP_READY=1
      break
    fi
    if ! kill -0 "$SERVE_PID" 2>/dev/null; then break; fi
    sleep 0.1 # sleep-allow: blender-job-poll (wait local HTTP TCP bind before xdg-open)
  done
  if [ "$HTTP_READY" != "1" ]; then
    echo "[studio] WARN: local HTTP server did not bind 127.0.0.1:${DEV_PORT}; skipping browser auto-open" >&2
  fi
fi
if [ ! -f "$ROOT/.cache/studio/textures/manifest.json" ]; then
  node "$ROOT/scripts/export_studio_textures.mjs"
fi
wait_bridge_ready "studio"

# Resolve relative file arguments against $ROOT (required for Flatpak CWD /app/blender)
BLENDER_FILES=()
BLENDER_FLAGS=()
IS_BACKGROUND=0
for arg in "$@"; do
  [ "$arg" = "--background" ] || [ "$arg" = "-b" ] && IS_BACKGROUND=1
  if [[ "$arg" != -* && "$arg" != /* && -e "$ROOT/$arg" ]]; then
    BLENDER_FILES+=("$ROOT/$arg")
  elif [[ "$arg" != -* && "$arg" == *.blend ]]; then
    BLENDER_FILES+=("$arg")
  else
    BLENDER_FLAGS+=("$arg")
  fi
done

GAME_URL="http://127.0.0.1:${DEV_PORT}/?studio=1&studioPort=${BRIDGE_PORT}&studioToken=${STUDIO_TOKEN}"
FX_GAME_URL="http://127.0.0.1:${DEV_PORT}/?studio=1&fxStudio=1&studioPort=${BRIDGE_PORT}&studioToken=${STUDIO_TOKEN}"
UI_GAME_URL="http://127.0.0.1:${DEV_PORT}/?studio=1&uiStudio=1&studioPort=${BRIDGE_PORT}&studioToken=${STUDIO_TOKEN}"
CINE_GAME_URL="http://127.0.0.1:${DEV_PORT}/?studio=1&cinematicStudio=1&studioPort=${BRIDGE_PORT}&studioToken=${STUDIO_TOKEN}"
echo "[studio] Open game with Live-Sync: $GAME_URL"
if [ "$MODE" = "fx" ]; then
  echo "[studio] Open FX & Post-FX Live:    $FX_GAME_URL"
  if [ "$HTTP_READY" = "1" ] && [ "${NO_OPEN:-0}" != "1" ] && [ "$IS_BACKGROUND" = "0" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$FX_GAME_URL" >/dev/null 2>&1 &
  fi
elif [ "$MODE" = "ui" ]; then
  echo "[studio] Open UI/UX Studio Live:    $UI_GAME_URL"
  if [ "$HTTP_READY" = "1" ] && [ "${NO_OPEN:-0}" != "1" ] && [ "$IS_BACKGROUND" = "0" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$UI_GAME_URL" >/dev/null 2>&1 &
  fi
elif [ "$MODE" = "cinematics" ]; then
  echo "[studio] Open Cinematics Live:      $CINE_GAME_URL"
  if [ "$HTTP_READY" = "1" ] && [ "${NO_OPEN:-0}" != "1" ] && [ "$IS_BACKGROUND" = "0" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$CINE_GAME_URL" >/dev/null 2>&1 &
  fi
fi
echo "[studio] Open 1-Click Workbench:    http://127.0.0.1:${DEV_PORT}/?studio=1&workbench=1&studioPort=${BRIDGE_PORT}&studioToken=${STUDIO_TOKEN}"

CMD_ARGS=()
[ "${#BLENDER_FILES[@]}" -gt 0 ] && CMD_ARGS+=("${BLENDER_FILES[@]}")
CMD_ARGS+=(--python "$ROOT/scripts/blender/studio_boot.py")
[ "${#BLENDER_FLAGS[@]}" -gt 0 ] && CMD_ARGS+=("${BLENDER_FLAGS[@]}")

RC=0
IB_ROOT="$ROOT" IRON_BASTION_REPO_ROOT="$ROOT" IB_AUTO_BIOME="${BIOME:-}" IB_AUTO_FX="${IB_AUTO_FX:-}" IB_AUTO_UI="${IB_AUTO_UI:-}" IB_AUTO_CINEMATICS="${IB_AUTO_CINEMATICS:-}" IB_CINEMA_SEQ="${IB_CINEMA_SEQ:-}" \
  IB_STUDIO_AUTO_CONNECT=1 IB_STUDIO_PORT="$BRIDGE_PORT" IB_STUDIO_TOKEN="$STUDIO_TOKEN" \
  IB_FX_GAME_URL="$FX_GAME_URL" IB_UI_GAME_URL="$UI_GAME_URL" IB_CINE_GAME_URL="$CINE_GAME_URL" \
  run_blender "${CMD_ARGS[@]}" &
BLENDER_PID=$!
wait "$BLENDER_PID" || RC=$?
BLENDER_PID=""
case "$RC" in
  0|130|137|143) exit 0 ;;
  *) exit "$RC" ;;
esac
