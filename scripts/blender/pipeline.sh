#!/usr/bin/env bash
set -euo pipefail

CMD="${1:-}"
if [[ $# -eq 0 ]]; then
  echo "Usage: $0 <install-ext|seed-all|export-all|render-biome|launch-biome> [args...]" >&2
  exit 2
fi
shift

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUN_BLENDER="${ROOT_DIR}/scripts/blender/run_blender.sh"

case "${CMD}" in
  install-ext)
    mkdir -p "${ROOT_DIR}/.cache/studio"
    "${RUN_BLENDER}" --command extension build \
      --source-dir "${ROOT_DIR}/blender/iron_bastion_studio" \
      --output-filepath "${ROOT_DIR}/.cache/studio/iron_bastion_studio.zip"
    "${RUN_BLENDER}" --command extension install-file \
      --repo user_default --enable "${ROOT_DIR}/.cache/studio/iron_bastion_studio.zip"
    ;;
  seed-all)
    if [[ "${SKIP_PREP:-0}" != "1" ]]; then
      node "${ROOT_DIR}/scripts/export_studio_textures.mjs"
      node "${ROOT_DIR}/scripts/export_procedural_to_glb.mjs" --all
    fi
    "${RUN_BLENDER}" --factory-startup --background --python-exit-code 1 \
      --python "${ROOT_DIR}/scripts/blender/seed_blend_scenes.py" -- \
      --all --seed-dir "${ROOT_DIR}/.cache/studio/seeds" --out-dir "${ROOT_DIR}/assets-src/blender"
    ;;
  export-all)
    mkdir -p "${ROOT_DIR}/.cache/studio/live"
    "${RUN_BLENDER}" --factory-startup --background --python-exit-code 1 \
      --python "${ROOT_DIR}/scripts/blender/export_glb.py" -- \
      --batch --blend-dir "${ROOT_DIR}/assets-src/blender" --out-dir "${ROOT_DIR}/.cache/studio/live"
    ;;
  render-biome)
    BKEY="${BIOME:-amazon}"
    case "${BKEY}" in
      ocean|canyon|amazon) ;;
      *)
        echo "Usage: BIOME=<ocean|canyon|amazon> $0 render-biome [args...]" >&2
        exit 2
        ;;
    esac
    SAMPLES="${SAMPLES:-64}"
    RES_X="${RES_X:-1280}"
    RES_Y="${RES_Y:-720}"
    for pair in "SAMPLES:${SAMPLES}" "RES_X:${RES_X}" "RES_Y:${RES_Y}"; do
      label="${pair%%:*}"
      val="${pair#*:}"
      if [[ ! "${val}" =~ ^[1-9][0-9]*$ ]]; then
        echo "ERREUR: ${label} doit etre un entier positif (recu: ${val})" >&2
        exit 2
      fi
    done
    OUT="${OUT:-${ROOT_DIR}/.cache/studio/renders/biome_${BKEY}_cycles_hq.png}"
    if [[ ! -f "${ROOT_DIR}/.cache/studio/textures/manifest.json" ]]; then
      node "${ROOT_DIR}/scripts/export_studio_textures.mjs"
    fi
    IB_ROOT="${ROOT_DIR}" "${RUN_BLENDER}" --fs-tmp --background --factory-startup --python-exit-code 1 \
      --python "${ROOT_DIR}/scripts/blender/render_biome_hq.py" -- \
      --repo-root "${ROOT_DIR}" --biome "${BKEY}" --samples "${SAMPLES}" \
      --res-x "${RES_X}" --res-y "${RES_Y}" --out "${OUT}" "$@"
    ;;
  launch-biome)
    SECTOR="${SECTOR:-view}"
    case "${SECTOR}" in
      s1|1|ocean) BKEY="ocean" ;;
      s2|2|canyon) BKEY="canyon" ;;
      s3|3|amazon) BKEY="amazon" ;;
      view) BKEY="${BIOME:-ocean}" ;;
      *)
        echo "Usage: SECTOR=<s1|s2|s3|view> [BIOME=<ocean|canyon|amazon>] $0 launch-biome [args...]" >&2
        exit 2
        ;;
    esac
    exec env BIOME="${BKEY}" bash "${ROOT_DIR}/scripts/studio_launch.sh" biome "$@"
    ;;
  *)
    echo "Usage: $0 <install-ext|seed-all|export-all|render-biome|launch-biome> [args...]" >&2
    exit 2
    ;;
esac
