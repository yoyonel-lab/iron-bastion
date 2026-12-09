#!/usr/bin/env bash
# Atomic static deployment of Iron Bastion (game + VitePress docs/) to o2switch (Cloud cPanel)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ -f "${REPO_ROOT}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${REPO_ROOT}/.env"
  set +a
fi

O2SWITCH_HOST="${O2SWITCH_HOST:-o2switch}"
REMOTE_PUBLIC_HTML="${REMOTE_PUBLIC_HTML:-public_html/iron-bastion}"
REMOTE_RELEASES_DIR="${REMOTE_RELEASES_DIR:-iron-bastion-releases}"
O2SWITCH_URL="${O2SWITCH_URL:-https://2026-pydbsrt.fr/iron-bastion/}"
RSYNC_BWLIMIT_KBPS="${RSYNC_BWLIMIT_KBPS:-20000}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
CURL_MAX_TIME="${CURL_MAX_TIME:-10}"
SSH_CONNECT_TIMEOUT="${SSH_CONNECT_TIMEOUT:-15}"
O2SWITCH_SSH_CONFIG="${O2SWITCH_SSH_CONFIG:-}"
ACTION="${1:-deploy}"

SSH_CMD=(ssh)
RSYNC_RSH_OPT=()
if [[ -n "${O2SWITCH_SSH_CONFIG}" ]]; then
  SSH_CMD=(ssh -F "${O2SWITCH_SSH_CONFIG}")
  RSYNC_RSH_OPT=(-e "ssh -F ${O2SWITCH_SSH_CONFIG}")
fi

check_ssh() {
  if ! "${SSH_CMD[@]}" -o BatchMode=yes -o ConnectTimeout="${SSH_CONNECT_TIMEOUT}" "${O2SWITCH_HOST}" "true"; then
    echo "ERROR: Cannot connect to '${O2SWITCH_HOST}' via SSH." >&2
    exit 1
  fi
}

curl_http_code() {
  curl -s --connect-timeout 5 --max-time "${CURL_MAX_TIME}" -o /dev/null -w '%{http_code}' "$1" || echo "000"
}

compute_rel_target() {
  node -e "const p=require('path'); console.log(p.posix.relative(p.posix.dirname(process.argv[1]), process.argv[2]));" "$1" "$2"
}

prepare_prod_bundle() {
  if [[ "${PREBUILT_PROD:-0}" != "1" || ! -f "${REPO_ROOT}/dist/manifest.json" ]]; then
    node "${REPO_ROOT}/scripts/build_prod.mjs"
  fi
}

prepare_docs_bundle() {
  command -v gitleaks >/dev/null 2>&1 || {
    echo "ERROR: gitleaks binary is required before public deploy." >&2
    exit 1
  }
  "${REPO_ROOT}/scripts/gitleaks_scan.sh" full
  node "${REPO_ROOT}/scripts/sanitize_docs.mjs" --check
  prepare_prod_bundle
  if [[ "${PREBUILT_DOCS:-0}" != "1" || ! -f "${REPO_ROOT}/docs/.vitepress/dist/index.html" ]]; then
    local sub_path="${REMOTE_PUBLIC_HTML#public_html/}"
    sub_path="${sub_path#/}"
    sub_path="${sub_path%/}"
    local docs_base="${DOCS_BASE:-/${sub_path}/docs/}"
    DOCS_BASE="${docs_base}" "${REPO_ROOT}/node_modules/.bin/vitepress" build "${REPO_ROOT}/docs"
  fi
  "${REPO_ROOT}/scripts/gitleaks_scan.sh" dist
}

resolve_manifest_assets() {
  local manifest_file="${REPO_ROOT}/dist/manifest.json"
  if [[ "${ACTION}" == "rollback" || ! -f "${manifest_file}" ]]; then
    local remote_manifest
    remote_manifest="$(curl -fsS --connect-timeout 5 --max-time "${CURL_MAX_TIME}" "${O2SWITCH_URL}manifest.json" 2>/dev/null || true)"
    if [[ -n "${remote_manifest}" ]]; then
      node -e "const m=JSON.parse(process.argv[1]); console.log((m.entries?.mainJs||'src/main.js')+'|'+(m.entries?.css||'styles/main.css'));" "${remote_manifest}"
      return 0
    fi
    echo "src/main.js|styles/main.css"
    return 0
  fi
  node -e "const fs=require('fs'); const m=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); console.log(m.entries.mainJs+'|'+m.entries.css);" "${manifest_file}"
}

verify_remote_http() {
  [[ -n "${O2SWITCH_URL}" ]] || return 0
  local entry_pair main_js_path main_css_path
  entry_pair="$(resolve_manifest_assets)"
  main_js_path="${entry_pair%%|*}"
  main_css_path="${entry_pair##*|}"
  local code_html code_bgm code_js code_css code_replay code_replay_deny code_gi code_bgm_midi code_bgm_sf code_docs code_docs_st4d code_docs_bench code_ver code_api code_replays code_dash code_dash_js code_dash_css code_wa_css code_src code_views code_mig code_runner
  code_html="$(curl_http_code "${O2SWITCH_URL}")"
  code_bgm="$(curl_http_code "${O2SWITCH_URL}bgm.html")"
  code_js="$(curl_http_code "${O2SWITCH_URL}${main_js_path}")"
  code_css="$(curl_http_code "${O2SWITCH_URL}${main_css_path}")"
  code_replay="$(curl_http_code "${O2SWITCH_URL}replays/campaign.ibr2")"
  code_replay_deny="$(curl_http_code "${O2SWITCH_URL}api/forbidden.ibr2")"
  code_gi="$(curl_http_code "${O2SWITCH_URL}assets/gi/sectors.gi.bin")"
  code_bgm_midi="$(curl_http_code "${O2SWITCH_URL}assets/bgm/level1.mid")"
  code_bgm_sf="$(curl_http_code "${O2SWITCH_URL}assets/audio/bgm-bank.ibsf.bin")"
  code_docs="$(curl_http_code "${O2SWITCH_URL}docs/")"
  code_docs_st4d="$(curl_http_code "${O2SWITCH_URL}docs/data/st4d.telemetry.bin")"
  code_docs_bench="$(curl_http_code "${O2SWITCH_URL}docs/data/benchmarks-history.bin")"
  code_ver="$(curl_http_code "${O2SWITCH_URL}version.json")"
  code_api="$(curl_http_code "${O2SWITCH_URL}api/telemetry.php")"
  code_replays="$(curl_http_code "${O2SWITCH_URL}api/replays.php")"
  code_dash="$(curl_http_code "${O2SWITCH_URL}api/dashboard.php")"
  code_dash_js="$(curl_http_code "${O2SWITCH_URL}api/assets/dashboard.js")"
  code_dash_css="$(curl_http_code "${O2SWITCH_URL}api/assets/dashboard.css")"
  code_wa_css="$(curl_http_code "${O2SWITCH_URL}vendor/webawesome/styles/webawesome.css")"
  code_src="$(curl_http_code "${O2SWITCH_URL}api/src/db.php")"
  code_views="$(curl_http_code "${O2SWITCH_URL}api/views/dashboard.php")"
  code_mig="$(curl_http_code "${O2SWITCH_URL}api/migrations/001_initial_schema.sql")"
  code_runner="$(curl_http_code "${O2SWITCH_URL}api/migrate.php")"
  echo "Verified -> ${O2SWITCH_URL} (index=${code_html}, bgm=${code_bgm}, js=${code_js} [${main_js_path}], css=${code_css} [${main_css_path}], replay=${code_replay}, replay_deny=${code_replay_deny}, gi=${code_gi}, bgm_midi=${code_bgm_midi}, bgm_sf=${code_bgm_sf}, docs=${code_docs}, docs_st4d=${code_docs_st4d}, docs_bench=${code_docs_bench}, version=${code_ver}, api=${code_api}, replays=${code_replays}, dash=${code_dash}, dash_js=${code_dash_js}, dash_css=${code_dash_css}, wa_css=${code_wa_css}, src=${code_src}, views=${code_views}, mig=${code_mig}, runner=${code_runner})"
  [[ "${code_html}" == "200" && "${code_bgm}" == "200" && "${code_js}" == "200" && "${code_css}" == "200" && "${code_replay}" == "200" && "${code_replay_deny}" == "403" && "${code_gi}" == "200" && "${code_bgm_midi}" == "200" && "${code_bgm_sf}" == "200" && "${code_docs}" == "200" && "${code_docs_st4d}" == "200" && "${code_docs_bench}" == "200" ]] || return 1
  if [[ "${ACTION}" != "rollback" ]]; then
    [[ "${code_ver}" == "200" ]] || return 1
    node "${REPO_ROOT}/scripts/lib/build_version.mjs" --compare-url "${O2SWITCH_URL}"
  fi
  if [[ "${ACTION}" != "rollback" && -f "${REPO_ROOT}/api/telemetry.php" ]]; then
    [[ "${code_api}" == "405" && "${code_replays}" == "401" && "${code_dash}" == "401" && "${code_dash_js}" == "200" && "${code_dash_css}" == "200" && "${code_wa_css}" == "200" && "${code_src}" == "403" && "${code_views}" == "403" && "${code_mig}" == "403" && "${code_runner}" == "403" ]] || return 1
  fi
}

sync_release_bundle() {
  local dest="$1"
  local link_dest="${2:-}"
  shift
  if [[ $# -gt 0 ]]; then shift; fi
  local app_link_opt=()
  local docs_link_opt=()
  if [[ -n "${link_dest}" ]]; then
    app_link_opt=(--link-dest="${link_dest}")
    docs_link_opt=(--link-dest="${link_dest}/docs")
  fi
  rsync -avz --delete --bwlimit="${RSYNC_BWLIMIT_KBPS}" "${RSYNC_RSH_OPT[@]}" "${app_link_opt[@]}" "$@" \
    --exclude="/docs" \
    --exclude="/version.json" \
    "${REPO_ROOT}/dist/" "${dest}/"

  rsync -avz --delete --bwlimit="${RSYNC_BWLIMIT_KBPS}" "${RSYNC_RSH_OPT[@]}" "${docs_link_opt[@]}" "$@" \
    "${REPO_ROOT}/docs/.vitepress/dist/" "${dest}/docs/"
}

resolve_prev_release_abs() {
  # shellcheck disable=SC2029
  "${SSH_CMD[@]}" "${O2SWITCH_HOST}" "
    set -euo pipefail
    TARGET=$(printf '%q' "${REMOTE_PUBLIC_HTML}")
    RELEASES_ABS=\$(readlink -f $(printf '%q' "${REMOTE_RELEASES_DIR}") 2>/dev/null || true)
    if [ -L \"\${TARGET}\" ] && [ -n \"\${RELEASES_ABS}\" ]; then
      CURR_ABS=\$(readlink -f \"\${TARGET}\" 2>/dev/null || true)
      case \"\${CURR_ABS}\" in
        \"\${RELEASES_ABS}\"/*)
          if [ -d \"\${CURR_ABS}\" ]; then
            printf '%s\n' \"\${CURR_ABS}\"
          fi
          ;;
      esac
    fi
  "
}

case "${ACTION}" in
  status)
    check_ssh
    # shellcheck disable=SC2029
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" "
      ls -ld $(printf '%q' "${REMOTE_PUBLIC_HTML}") 2>/dev/null || echo 'Not deployed yet'
      ls -1r $(printf '%q' "${REMOTE_RELEASES_DIR}") 2>/dev/null | head -n 5 || true
    "
    if [[ -n "${O2SWITCH_URL}" ]]; then
      echo "HTTP ${O2SWITCH_URL} -> $(curl_http_code "${O2SWITCH_URL}")"
      echo "HTTP ${O2SWITCH_URL}docs/ -> $(curl_http_code "${O2SWITCH_URL}docs/")"
      echo "HTTP ${O2SWITCH_URL}version.json -> $(curl_http_code "${O2SWITCH_URL}version.json")"
      node "${REPO_ROOT}/scripts/lib/build_version.mjs" --compare-url "${O2SWITCH_URL}" || true
    fi
    ;;
  dry-run)
    prepare_docs_bundle
    check_ssh
    sync_release_bundle "${O2SWITCH_HOST}:${REMOTE_PUBLIC_HTML}" "" --dry-run
    ;;
  deploy)
    prepare_docs_bundle
    check_ssh
    TS="$(date -u +%Y%m%dT%H%M%SZ)"
    DEPLOYED_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    RELEASE_DIR="${REMOTE_RELEASES_DIR}/${TS}"
    REL_TARGET="$(compute_rel_target "${REMOTE_PUBLIC_HTML}" "${RELEASE_DIR}")"
    LEGACY_WEBROOT_RELEASES="${REMOTE_PUBLIC_HTML}.releases"
    TMP_VERSION_FILE="$(mktemp)"
    trap 'rm -f "${TMP_VERSION_FILE}"' EXIT
    node "${REPO_ROOT}/scripts/lib/build_version.mjs" \
      --env production \
      --release-id "${TS}" \
      --deployed-at "${DEPLOYED_ISO}" \
      --out "${TMP_VERSION_FILE}"
    chmod 644 "${TMP_VERSION_FILE}"
    # shellcheck disable=SC2029
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" "mkdir -p $(printf '%q' "${RELEASE_DIR}/docs")"
    PREV_RELEASE_ABS="$(resolve_prev_release_abs)"
    if [[ -n "${PREV_RELEASE_ABS}" ]]; then
      echo "Incremental deploy via --link-dest=${PREV_RELEASE_ABS}"
    fi
    sync_release_bundle "${O2SWITCH_HOST}:${RELEASE_DIR}" "${PREV_RELEASE_ABS}"
    rsync -avz --chmod=F644 --bwlimit="${RSYNC_BWLIMIT_KBPS}" "${RSYNC_RSH_OPT[@]}" \
      "${TMP_VERSION_FILE}" "${O2SWITCH_HOST}:${RELEASE_DIR}/version.json"
    # shellcheck disable=SC2029
    PREV_LINK_TARGET="$("${SSH_CMD[@]}" "${O2SWITCH_HOST}" "
      set -euo pipefail
      TARGET=$(printf '%q' "${REMOTE_PUBLIC_HTML}")
      if [ -L \"\${TARGET}\" ]; then
        readlink \"\${TARGET}\" || true
      fi
    ")"
    # shellcheck disable=SC2029
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" "
      set -euo pipefail
      # Persistent off-webroot data dir (SQLite + IBR2 replays) lives in parent of public_html (ADR-0012):
      # ensure directory & 0700 permissions exist and remain untouched across atomic symlink swaps and release pruning.
      DATA_PARENT=\$(dirname \"\$(readlink -f public_html 2>/dev/null || echo \"\${HOME}/public_html\")\")
      (umask 077 && mkdir -p \"\${DATA_PARENT}/iron-bastion-data/replays\")
      chmod 700 \"\${DATA_PARENT}/iron-bastion-data\" \"\${DATA_PARENT}/iron-bastion-data/replays\" || true
      if [ -f $(printf '%q' "${RELEASE_DIR}/api/migrate.php") ]; then
        php $(printf '%q' "${RELEASE_DIR}/api/migrate.php") up
      fi
      TARGET=$(printf '%q' "${REMOTE_PUBLIC_HTML}")
      RELEASES=$(printf '%q' "${REMOTE_RELEASES_DIR}")
      if [ -d \"\${TARGET}\" ] && [ ! -L \"\${TARGET}\" ]; then
        mv \"\${TARGET}\" \"\${TARGET}.pre-atomic-${TS}\"
      fi
      touch \"\${RELEASES}/${TS}\"
      rm -rf \"\${TARGET}.next\"
      ln -sfn $(printf '%q' "${REL_TARGET}") \"\${TARGET}.next\"
      mv -Tf \"\${TARGET}.next\" \"\${TARGET}\"
      # Terminate LiteSpeed lsphp workers so PHP OPcache + realpath_cache pick up the new symlink target immediately
      # (SIGUSR1 exits 0 without recycling lsphp on o2switch/CloudLinux)
      pkill -TERM -u \"\${USER}\" lsphp >/dev/null 2>&1 || true
    "
    if ! verify_remote_http; then
      if [[ -n "${PREV_LINK_TARGET}" && "${PREV_LINK_TARGET}" != "${REL_TARGET}" ]]; then
        echo "ERROR: Post-swap HTTP verification failed — rolling back ${REL_TARGET} -> ${PREV_LINK_TARGET}..." >&2
        # shellcheck disable=SC2029
        "${SSH_CMD[@]}" "${O2SWITCH_HOST}" "
          set -euo pipefail
          TARGET=$(printf '%q' "${REMOTE_PUBLIC_HTML}")
          rm -rf \"\${TARGET}.next\"
          ln -sfn $(printf '%q' "${PREV_LINK_TARGET}") \"\${TARGET}.next\"
          mv -Tf \"\${TARGET}.next\" \"\${TARGET}\"
          pkill -TERM -u \"\${USER}\" lsphp >/dev/null 2>&1 || true
        "
      fi
      exit 1
    fi
    # Prune old releases & remove legacy webroot releases dir only after post-swap HTTP verification succeeds
    # shellcheck disable=SC2029
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" "
      set -euo pipefail
      RELEASES=$(printf '%q' "${REMOTE_RELEASES_DIR}")
      LEGACY=$(printf '%q' "${LEGACY_WEBROOT_RELEASES}")
      (ls -1dr \"\${RELEASES}\"/* 2>/dev/null | grep -vxF \"\${RELEASES}/${TS}\" || true) | tail -n +${KEEP_RELEASES} | xargs -r rm -rf
      if [ \"\${RELEASES}\" != \"\${LEGACY}\" ] && [ -d \"\${LEGACY}\" ]; then
        rm -rf \"\${LEGACY}\"
      fi
    "
    if [[ -n "${O2SWITCH_URL}" && "${REMOTE_RELEASES_DIR}" != "${LEGACY_WEBROOT_RELEASES}" ]]; then
      LEGACY_RELEASES_CODE="$(curl_http_code "${O2SWITCH_URL%/}.releases/")"
      echo "Off-webroot check -> ${O2SWITCH_URL%/}.releases/ (HTTP ${LEGACY_RELEASES_CODE}, expected 404/403 OK)"
      [[ "${LEGACY_RELEASES_CODE}" == "404" || "${LEGACY_RELEASES_CODE}" == "403" ]] || {
        echo "ERROR: Legacy webroot releases URL still exposed (HTTP ${LEGACY_RELEASES_CODE})" >&2
        exit 1
      }
    fi
    ;;
  rollback)
    check_ssh
    REL_PREFIX="$(compute_rel_target "${REMOTE_PUBLIC_HTML}" "${REMOTE_RELEASES_DIR}")"
    # shellcheck disable=SC2029
    "${SSH_CMD[@]}" "${O2SWITCH_HOST}" "
      set -euo pipefail
      TARGET=$(printf '%q' "${REMOTE_PUBLIC_HTML}")
      RELEASES=$(printf '%q' "${REMOTE_RELEASES_DIR}")
      CURR=\$(basename \"\$(readlink -f \"\${TARGET}\")\")
      PREV=\$(ls -1r \"\${RELEASES}\" | grep -vxF \"\${CURR}\" | head -n 1 || true)
      if [ -z \"\${PREV}\" ]; then
        echo 'ERROR: No previous release available for rollback.' >&2
        exit 1
      fi
      rm -rf \"\${TARGET}.next\"
      ln -sfn \"${REL_PREFIX}/\${PREV}\" \"\${TARGET}.next\"
      mv -Tf \"\${TARGET}.next\" \"\${TARGET}\"
      pkill -TERM -u \"\${USER}\" lsphp >/dev/null 2>&1 || true
      echo \"Rolled back \${CURR} -> \${PREV}\"
    "
    verify_remote_http
    ;;
  *)
    echo "Usage: $0 {deploy|dry-run|rollback|status}"
    exit 1
    ;;
esac
