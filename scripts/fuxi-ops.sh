#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FUXI_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
EXTERNAL_OUTBOX_DIR="${EXTERNAL_OUTBOX_DIR:-/root/apps/external-results/fuxi/outbox}"

export TZ="${TZ:-Asia/Shanghai}"
export PATH="/usr/local/bin:/usr/bin:/bin:${PATH:-}"
TODAY="$(date +%Y-%m-%d)"

cd "${FUXI_ROOT}"

usage() {
  cat <<'EOF'
Usage: scripts/fuxi-ops.sh <command> [args]

Commands:
  status                               Show auth presence, LLM presence, health, last-run, alerts, latest inbox/outbox
  health [--smoke-no-auth]             Check Huitun login state & headless Chromium (exit 0/2/3/4)
  probe-xhr [--wait N] [--url URLs]    Discover real Huitun XHR endpoints (sanitized)
  harvest [morning|afternoon|night|all] [--date YYYY-MM-DD] [--limit N] [--only SLOT] [--browser|--dry-run|--tasks a,b]
  ingest [--date YYYY-MM-DD] [--raw-dir DIR]
  synthesize-daily [--date YYYY-MM-DD]  Run parallel LLM synthesis + 12/12 validate + optional publish
  run-daily [--date YYYY-MM-DD] [--skip-synthesize]  Run audit-inbox -> plan-pool -> synthesize-daily -> dispatch -> evolve
  publish [--date YYYY-MM-DD]          Run validate-outbox (12/12 Stage 0 gates) & rsync to external-results
EOF
}

acquire_ops_lock() {
  local mode="${1:-nonblock}"
  if ! command -v flock >/dev/null 2>&1; then
    return 0
  fi
  mkdir -p "${FUXI_ROOT}/data/harvester"
  local lock_file="${FUXI_ROOT}/data/harvester/.fuxi-ops.lock"
  exec 9>"${lock_file}"
  if [[ "${mode}" == "wait" ]]; then
    if ! flock -w 1800 9; then
      echo "[fuxi-ops] ERROR: Timed out waiting for ops lock (${lock_file})" >&2
      return 1
    fi
  else
    if ! flock -n 9; then
      echo "[fuxi-ops] INFO: Another fuxi-ops job holds ${lock_file}; skipping this run"
      return 75
    fi
  fi
  return 0
}

ensure_dispatch_queue() {
  local target_date="$1"
  local qfile="${FUXI_ROOT}/dispatch/${target_date}/harvester-queue.json"
  if [[ -f "${qfile}" ]]; then
    return 0
  fi
  local latest_inbox=""
  latest_inbox="$(ls -1 "${FUXI_ROOT}/data/inbox" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' | sort | tail -n 1 || true)"
  if [[ -z "${latest_inbox}" ]]; then
    echo "[fuxi-ops] WARNING: No prior inbox found to build dispatch queue for ${target_date}" >&2
    return 0
  fi
  echo "[fuxi-ops] Missing dispatch queue for ${target_date}; auto-generating from inbox=${latest_inbox}"
  node "${FUXI_ROOT}/bin/fuxi.mjs" dispatch --date "${target_date}" --inbox-date "${latest_inbox}"
}

write_harvest_last_run() {
  local ok_flag="$1"
  local status_str="$2"
  local exit_code="$3"
  local target_date="$4"
  local shift_name="$5"
  local slots_csv="$6"
  local failed_csv="$7"
  local started_at="$8"
  local finished_at="$9"
  local msg="${10}"
  mkdir -p "${FUXI_ROOT}/data/harvester"
  FUXI_ROOT_ENV="${FUXI_ROOT}" node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const [okStr, status, exitCodeStr, date, shift, slotsCsv, failedCsv, startedAt, finishedAt, message] = process.argv.slice(1);
    const ok = okStr === "true";
    const root = process.env.FUXI_ROOT_ENV;
    const harvesterDir = path.join(root, "data/harvester");
    const lastRun = {
      ok,
      mode: "api-direct",
      status,
      exitCode: Number(exitCodeStr),
      date,
      shift,
      slots: slotsCsv ? slotsCsv.split(",").filter(Boolean) : [],
      failedSlots: failedCsv ? failedCsv.split(",").filter(Boolean) : [],
      startedAt,
      finishedAt,
      message,
    };
    fs.writeFileSync(path.join(harvesterDir, "last-run.json"), JSON.stringify(lastRun, null, 2) + "\n");
    const alertPath = path.join(harvesterDir, "auth-alert.json");
    if (ok && fs.existsSync(alertPath)) {
      fs.unlinkSync(alertPath);
    } else if (status === "AUTH_EXPIRED") {
      const alert = {
        alert: "HUITUN_AUTH_EXPIRED",
        date,
        shift,
        exitCode: Number(exitCodeStr),
        detectedAt: finishedAt,
        message,
        action: "Run locally: npm run huitun:auth-export && npm run huitun:auth-push",
      };
      fs.writeFileSync(alertPath, JSON.stringify(alert, null, 2) + "\n");
    }
  ' "${ok_flag}" "${status_str}" "${exit_code}" "${target_date}" "${shift_name}" "${slots_csv}" "${failed_csv}" "${started_at}" "${finished_at}" "${msg}"
}

load_llm_env() {
  local candidates=()
  if [[ -n "${FUXI_LLM_ENV_FILE:-}" ]]; then candidates+=("${FUXI_LLM_ENV_FILE}"); fi
  candidates+=("${FUXI_ROOT}/.env" "/root/apps/showme/.env")
  local env_file=""
  for env_file in "${candidates[@]}"; do
    [[ -r "${env_file}" ]] || continue
    # Load ONLY missing FUXI_LLM_* and DEEPSEEK_* keys in-memory without printing any value
    while IFS= read -r raw_line || [[ -n "${raw_line}" ]]; do
      local line="${raw_line#export }"
      if [[ "${line}" =~ ^(FUXI_LLM_|MOONSHOT_|KIMI_|DEEPSEEK_|HUITUN_)[A-Za-z0-9_]*= ]]; then
        local key="${line%%=*}"
        if [[ -z "${!key:-}" ]]; then
          local val="${line#*=}"
          val="${val%\"}"
          val="${val#\"}"
          val="${val%\'}"
          val="${val#\'}"
          export "${key}=${val}"
        fi
      fi
    done < "${env_file}"
  done
}

run_synthesize_and_publish() {
  local target_date="$1"
  load_llm_env
  if [[ -z "${FUXI_LLM_API_KEY:-}" && -z "${MOONSHOT_API_KEY:-}" && -z "${KIMI_API_KEY:-}" && -z "${FUXI_LLM_FALLBACK_API_KEY:-}" && -z "${FUXI_LLM_FALLBACK2_API_KEY:-}" && -z "${DEEPSEEK_API_KEY:-}" ]]; then
    echo "[fuxi-ops] WARNING: No LLM API key configured across any tier; skipping LLM synthesis" >&2
    return 2
  fi
  local provider="${FUXI_LLM_PROVIDER:-}"
  if [[ -z "${provider}" ]]; then
    if [[ "${FUXI_LLM_BASE_URL:-}" == *"/v1beta"* || "${FUXI_LLM_MODEL:-}" == gemini-* ]]; then
      provider="gemini_native"
    elif [[ "${FUXI_LLM_BASE_URL:-}" == *"moonshot.cn"* || "${FUXI_LLM_MODEL:-}" == kimi-* ]]; then
      provider="moonshot"
    else
      provider="deepseek"
    fi
  fi
  if [[ "${provider}" == "kimi" ]]; then provider="moonshot"; fi
  if [[ "${provider}" == "gemini" ]]; then provider="gemini_native"; fi
  local model=""
  if [[ "${provider}" == "gemini_native" ]]; then
    model="${FUXI_LLM_MODEL:-gemini-4-neon}"
  elif [[ "${provider}" == "moonshot" ]]; then
    model="${FUXI_LLM_MODEL:-kimi-k3.2-flash}"
  else
    model="${FUXI_LLM_MODEL:-deepseek-flash}"
  fi
  local conc="${FUXI_LLM_CONCURRENCY:-5}"
  local extra_args=()
  if [[ -n "${FUXI_LLM_BASE_URL:-}" ]]; then extra_args+=(--base-url "${FUXI_LLM_BASE_URL}"); fi
  if [[ "${provider}" == "gemini_native" ]]; then extra_args+=(--scope-pool-to-lane --no-stream); fi
  if [[ "${provider}" == "moonshot" ]]; then extra_args+=(--no-stream); fi
  local fb_args=()
  local fb_labels=()
  if [[ -n "${FUXI_LLM_FALLBACK_PROVIDER:-}" || -n "${FUXI_LLM_FALLBACK_BASE_URL:-}" || -n "${FUXI_LLM_FALLBACK_MODEL:-}" ]]; then
    if [[ -n "${FUXI_LLM_FALLBACK_PROVIDER:-}" ]]; then fb_args+=(--fallback-provider "${FUXI_LLM_FALLBACK_PROVIDER}"); fi
    if [[ -n "${FUXI_LLM_FALLBACK_BASE_URL:-}" ]]; then fb_args+=(--fallback-base-url "${FUXI_LLM_FALLBACK_BASE_URL}"); fi
    if [[ -n "${FUXI_LLM_FALLBACK_MODEL:-}" ]]; then fb_args+=(--fallback-model "${FUXI_LLM_FALLBACK_MODEL}"); fi
    fb_labels+=("${FUXI_LLM_FALLBACK_PROVIDER:-auto}/${FUXI_LLM_FALLBACK_MODEL:-default}")
  fi
  if [[ -n "${FUXI_LLM_FALLBACK2_PROVIDER:-}" || -n "${FUXI_LLM_FALLBACK2_BASE_URL:-}" || -n "${FUXI_LLM_FALLBACK2_MODEL:-}" ]]; then
    if [[ -n "${FUXI_LLM_FALLBACK2_PROVIDER:-}" ]]; then fb_args+=(--fallback2-provider "${FUXI_LLM_FALLBACK2_PROVIDER}"); fi
    if [[ -n "${FUXI_LLM_FALLBACK2_BASE_URL:-}" ]]; then fb_args+=(--fallback2-base-url "${FUXI_LLM_FALLBACK2_BASE_URL}"); fi
    if [[ -n "${FUXI_LLM_FALLBACK2_MODEL:-}" ]]; then fb_args+=(--fallback2-model "${FUXI_LLM_FALLBACK2_MODEL}"); fi
    fb_labels+=("${FUXI_LLM_FALLBACK2_PROVIDER:-auto}/${FUXI_LLM_FALLBACK2_MODEL:-default}")
  elif [[ "${provider}" != "deepseek" && "${FUXI_LLM_FALLBACK_PROVIDER:-}" != "deepseek" && -n "${DEEPSEEK_API_KEY:-}" && "${FUXI_LLM_FALLBACK_DISABLE:-0}" != "1" ]]; then
    if [[ ${#fb_labels[@]} -eq 0 ]]; then
      fb_args+=(--fallback-provider deepseek --fallback-model deepseek-flash)
    else
      fb_args+=(--fallback2-provider deepseek --fallback2-model deepseek-flash)
    fi
    fb_labels+=("deepseek/deepseek-flash")
  fi
  local fb_label="none"
  if [[ ${#fb_labels[@]} -gt 0 ]]; then
    local IFS=" -> "
    fb_label="${fb_labels[*]}"
  fi
  echo "[fuxi-ops] Synthesizing ${target_date} (primary=${provider}/${model}, batch=parallel, concurrency=${conc}, fallbacks=${fb_label})"
  node "${FUXI_ROOT}/bin/fuxi.mjs" synthesize \
    --date "${target_date}" \
    --mode llm \
    --provider "${provider}" \
    --model "${model}" \
    --batch-strategy parallel \
    --concurrency "${conc}" \
    ${extra_args[@]+"${extra_args[@]}"} \
    ${fb_args[@]+"${fb_args[@]}"} \
    --render
  echo "[fuxi-ops] Validating outbox for ${target_date} (12/12 Stage 0 gates)"
  node "${FUXI_ROOT}/bin/fuxi.mjs" validate-outbox --date "${target_date}" --stage0
  if [[ "${FUXI_AUTO_PUBLISH:-1}" == "1" ]]; then
    mkdir -p "${EXTERNAL_OUTBOX_DIR}/${target_date}"
    rsync -a --exclude='.DS_Store' "${FUXI_ROOT}/outbox/${target_date}/" "${EXTERNAL_OUTBOX_DIR}/${target_date}/"
    echo "[fuxi-ops] Published ${target_date} -> ${EXTERNAL_OUTBOX_DIR}/${target_date}/"
  fi
}

parse_date_arg() {
  local def="$1"; shift || true
  local out="${def}"
  while [[ $# -gt 0 ]]; do
    if [[ "$1" == "--date" && $# -ge 2 ]]; then
      out="$2"; shift 2
    else
      shift
    fi
  done
  echo "${out}"
}

next_date() {
  node -e '
    const [y, m, d] = process.argv[1].split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + 1));
    process.stdout.write(dt.toISOString().slice(0, 10));
  ' "$1"
}

CMD="${1:-}"
shift || true

case "${CMD}" in
  status)
    echo "=== FUXI OPS STATUS (${TODAY}) ==="
    echo "FUXI_ROOT=${FUXI_ROOT}"
    echo "EXTERNAL_OUTBOX_DIR=${EXTERNAL_OUTBOX_DIR}"
    if [[ -f "${FUXI_ROOT}/.secrets/huitun-storage-state.json" ]]; then
      echo "AUTH_STATE=PRESENT ($(stat -c '%a %sB %y' "${FUXI_ROOT}/.secrets/huitun-storage-state.json" 2>/dev/null || stat -f '%Lp %zB %Sm' "${FUXI_ROOT}/.secrets/huitun-storage-state.json"))"
    else
      echo "AUTH_STATE=MISSING"
    fi
    if [[ -f "${FUXI_ROOT}/scripts-local/huitun-api-harvest.mjs" ]]; then
      echo "API_HARVESTER=PRESENT"
    else
      echo "API_HARVESTER=MISSING"
    fi
    load_llm_env
    local_primary_key="MISSING"
    local_moonshot_key="MISSING"
    local_fb_key="MISSING"
    local_ds_key="MISSING"
    if [[ -n "${FUXI_LLM_API_KEY:-}" ]]; then local_primary_key="SET"; fi
    if [[ -n "${MOONSHOT_API_KEY:-}" || -n "${KIMI_API_KEY:-}" ]]; then local_moonshot_key="SET"; fi
    if [[ -n "${FUXI_LLM_FALLBACK_API_KEY:-}" ]]; then local_fb_key="SET"; fi
    if [[ -n "${DEEPSEEK_API_KEY:-}" ]]; then local_ds_key="SET"; fi
    echo "LLM_PRIMARY=${FUXI_LLM_PROVIDER:-auto}/${FUXI_LLM_MODEL:-default} (FUXI_LLM_API_KEY=${local_primary_key}, MOONSHOT_API_KEY=${local_moonshot_key})"
    echo "LLM_SECONDARY=${FUXI_LLM_FALLBACK_PROVIDER:-none}/${FUXI_LLM_FALLBACK_MODEL:-none} (FUXI_LLM_FALLBACK_API_KEY=${local_fb_key})"
    echo "LLM_TERTIARY=${FUXI_LLM_FALLBACK2_PROVIDER:-auto}/${FUXI_LLM_FALLBACK2_MODEL:-deepseek-flash} (DEEPSEEK_API_KEY=${local_ds_key})"
    if [[ -f "${FUXI_ROOT}/data/harvester/endpoints-config.json" ]]; then
      node -e 'const c=require("./data/harvester/endpoints-config.json"); console.log("ENDPOINTS_CALIBRATED=" + Boolean(c.calibrated));'
    else
      echo "ENDPOINTS_CALIBRATED=false (missing endpoints-config.json)"
    fi
    if [[ -f "${FUXI_ROOT}/data/harvester/auth-alert.json" ]]; then
      echo "--- AUTH ALERT ---"
      cat "${FUXI_ROOT}/data/harvester/auth-alert.json"
    fi
    for f in health.json last-run.json cursor-state.json; do
      if [[ -f "${FUXI_ROOT}/data/harvester/${f}" ]]; then
        echo "--- ${f} ---"
        head -n 20 "${FUXI_ROOT}/data/harvester/${f}"
      else
        echo "--- ${f} --- (none)"
      fi
    done
    echo "LATEST_INBOX=$(ls -1 "${FUXI_ROOT}/data/inbox" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' | sort | tail -n 1 || true)"
    echo "LATEST_OUTBOX=$(ls -1 "${FUXI_ROOT}/outbox" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' | sort | tail -n 1 || true)"
    if [[ -f "${FUXI_ROOT}/data/catalog/sku-master.json" ]]; then
      echo "--- CATALOG SUMMARY ---"
      node "${FUXI_ROOT}/bin/fuxi.mjs" catalog-status || true
    else
      echo "CATALOG_MASTER=MISSING"
    fi
    if command -v pm2 >/dev/null 2>&1; then
      echo "--- PM2 SCOUT ---"
      pm2 describe fuxi-sku-scout --no-color 2>/dev/null | grep -E "status|memory|restarts|uptime" | head -n 6 || echo "fuxi-sku-scout=NOT_REGISTERED"
    fi
    ;;

  health)
    exec node "${FUXI_ROOT}/bin/fuxi.mjs" huitun-health "$@"
    ;;

  probe-xhr)
    exec node "${FUXI_ROOT}/bin/fuxi.mjs" huitun-probe-xhr "$@"
    ;;

  harvest)
    SHIFT="morning"
    if [[ $# -gt 0 && "$1" != --* ]]; then
      SHIFT="$1"
      shift
    fi
    ORIG_ARGS=("$@")
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    LIMIT_VAL=""
    ONLY_VAL=""
    USE_LEGACY=0
    LEGACY_SKU=0
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --limit)
          LIMIT_VAL="${2:-}"; shift 2 || shift
          ;;
        --only)
          ONLY_VAL="${2:-}"; shift 2 || shift
          ;;
        --legacy-sku)
          LEGACY_SKU=1; shift
          ;;
        --browser|--dry-run|--tasks)
          USE_LEGACY=1; shift
          ;;
        *)
          shift
          ;;
      esac
    done
    if [[ "${USE_LEGACY}" == "1" || ! -f "${FUXI_ROOT}/scripts-local/huitun-api-harvest.mjs" ]]; then
      exec node "${FUXI_ROOT}/bin/fuxi.mjs" huitun-run --shift "${SHIFT}" --date "${TARGET_DATE}" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}
    fi

    LOCK_RC=0
    acquire_ops_lock nonblock || LOCK_RC=$?
    if [[ "${LOCK_RC}" == "75" ]]; then
      exit 0
    elif [[ "${LOCK_RC}" != "0" ]]; then
      exit "${LOCK_RC}"
    fi

    STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    if [[ ! -f "${FUXI_ROOT}/.secrets/huitun-storage-state.json" ]]; then
      FINISHED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      echo "[fuxi-ops] ERROR: Missing Huitun storage state (${FUXI_ROOT}/.secrets/huitun-storage-state.json)" >&2
      write_harvest_last_run "false" "AUTH_EXPIRED" "2" "${TARGET_DATE}" "${SHIFT}" "" "" "${STARTED_AT}" "${FINISHED_AT}" "Missing .secrets/huitun-storage-state.json; refresh login state via npm run huitun:auth-export && npm run huitun:auth-push"
      exit 2
    fi

    ensure_dispatch_queue "${TARGET_DATE}"

    HAS_CATALOG=0
    if [[ -f "${FUXI_ROOT}/data/catalog/sku-master.json" && "${LEGACY_SKU}" == "0" ]]; then
      HAS_CATALOG=1
    fi
    SLOTS=()
    if [[ -n "${ONLY_VAL}" ]]; then
      SLOTS=("${ONLY_VAL}")
    else
      case "${SHIFT}" in
        night)
          if [[ "${HAS_CATALOG}" == "1" ]]; then
            SLOTS=(probe competitor)
          else
            SLOTS=(probe sku competitor)
          fi
          ;;
        morning)
          SLOTS=(hotwords viral)
          ;;
        afternoon)
          SLOTS=(viral)
          ;;
        all)
          SLOTS=(all)
          ;;
        *)
          echo "[fuxi-ops] ERROR: Unknown shift '${SHIFT}' (expected morning|afternoon|night|all)" >&2
          exit 1
          ;;
      esac
    fi

    SLOTS_CSV="$(IFS=,; echo "${SLOTS[*]}")"
    FAILED_SLOTS=()
    AUTH_EXPIRED=0
    for slot in "${SLOTS[@]}"; do
      slot_args=(--date "${TARGET_DATE}" --only "${slot}")
      if [[ -n "${LIMIT_VAL}" ]]; then
        slot_args+=(--limit "${LIMIT_VAL}")
      fi
      echo "[fuxi-ops] API harvest ${TARGET_DATE} shift=${SHIFT} slot=${slot}"
      set +e
      node "${FUXI_ROOT}/scripts-local/huitun-api-harvest.mjs" "${slot_args[@]}"
      SLOT_RC=$?
      set -e
      if [[ "${SLOT_RC}" == "0" ]]; then
        if [[ "${slot}" != "all" && -f "${FUXI_ROOT}/logs/huitun-api-harvest-${TARGET_DATE}.json" ]]; then
          cp -f "${FUXI_ROOT}/logs/huitun-api-harvest-${TARGET_DATE}.json" "${FUXI_ROOT}/logs/huitun-api-harvest-${TARGET_DATE}-${slot}.json"
        fi
      elif [[ "${SLOT_RC}" == "2" || "${SLOT_RC}" == "3" ]]; then
        echo "[fuxi-ops] ERROR: Huitun auth expired during slot=${slot} (rc=${SLOT_RC}); aborting remaining slots" >&2
        AUTH_EXPIRED=1
        FAILED_SLOTS+=("${slot}:auth(${SLOT_RC})")
        break
      else
        echo "[fuxi-ops] WARNING: slot=${slot} failed (rc=${SLOT_RC}); continuing remaining slots" >&2
        FAILED_SLOTS+=("${slot}:rc(${SLOT_RC})")
      fi
    done

    RAW_DIR="${FUXI_ROOT}/data/harvester/raw/${TARGET_DATE}"
    if [[ "${SHIFT}" == "morning" && "${HAS_CATALOG}" == "1" && "${AUTH_EXPIRED}" == "0" && -d "${RAW_DIR}" ]]; then
      load_llm_env
      echo "[fuxi-ops] Running catalog-urgent-enrich for ${TARGET_DATE}"
      set +e
      node "${FUXI_ROOT}/bin/fuxi.mjs" catalog-urgent-enrich --date "${TARGET_DATE}" --max-items 5
      URGENT_RC=$?
      set -e
      if [[ "${URGENT_RC}" != "0" ]]; then
        echo "[fuxi-ops] WARNING: catalog-urgent-enrich exited rc=${URGENT_RC}; continuing ingest" >&2
      fi
      if [[ -f "${FUXI_ROOT}/scripts/fetch-breaking-skincare.mjs" ]]; then
        echo "[fuxi-ops] Running login-free breaking skincare radar for ${TARGET_DATE}"
        node "${FUXI_ROOT}/scripts/fetch-breaking-skincare.mjs" --date "${TARGET_DATE}" || echo "[fuxi-ops] WARNING: fetch-breaking-skincare skipped" >&2
      fi
    fi
    INGEST_RC=0
    if [[ -d "${RAW_DIR}" ]] && [[ -n "$(ls -A "${RAW_DIR}" 2>/dev/null || true)" ]]; then
      echo "[fuxi-ops] Running huitun-ingest for ${TARGET_DATE}"
      set +e
      node "${FUXI_ROOT}/bin/fuxi.mjs" huitun-ingest --date "${TARGET_DATE}"
      INGEST_RC=$?
      set -e
      if [[ "${INGEST_RC}" != "0" ]]; then
        FAILED_SLOTS+=("ingest:rc(${INGEST_RC})")
      fi
    fi

    FINISHED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    FAILED_CSV="$(IFS=,; echo "${FAILED_SLOTS[*]+"${FAILED_SLOTS[*]}"}")"
    if [[ "${AUTH_EXPIRED}" == "1" ]]; then
      write_harvest_last_run "false" "AUTH_EXPIRED" "3" "${TARGET_DATE}" "${SHIFT}" "${SLOTS_CSV}" "${FAILED_CSV}" "${STARTED_AT}" "${FINISHED_AT}" "Huitun cookie expired or rejected (401/403). Refresh via npm run huitun:auth-export && npm run huitun:auth-push."
      exit 3
    elif [[ "${#FAILED_SLOTS[@]}" -gt 0 ]]; then
      write_harvest_last_run "false" "PARTIAL_ERROR" "1" "${TARGET_DATE}" "${SHIFT}" "${SLOTS_CSV}" "${FAILED_CSV}" "${STARTED_AT}" "${FINISHED_AT}" "One or more harvest/ingest slots failed: ${FAILED_CSV}"
      exit 1
    else
      write_harvest_last_run "true" "OK" "0" "${TARGET_DATE}" "${SHIFT}" "${SLOTS_CSV}" "" "${STARTED_AT}" "${FINISHED_AT}" "API-direct harvest and ingest completed cleanly."
      exit 0
    fi
    ;;

  ingest)
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    exec node "${FUXI_ROOT}/bin/fuxi.mjs" huitun-ingest --date "${TARGET_DATE}" "$@"
    ;;

  synthesize-daily)
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    run_synthesize_and_publish "${TARGET_DATE}"
    ;;

  run-daily)
    acquire_ops_lock wait
    SKIP_SYNTH=0
    for arg in "$@"; do
      if [[ "${arg}" == "--skip-synthesize" ]]; then
        SKIP_SYNTH=1
      fi
    done
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    NEXT_DAY="$(next_date "${TARGET_DATE}")"
    if [[ ! -d "${FUXI_ROOT}/data/inbox/${TARGET_DATE}" ]]; then
      RAW_DIR="${FUXI_ROOT}/data/harvester/raw/${TARGET_DATE}"
      if [[ -d "${RAW_DIR}" ]] && [[ -n "$(ls -A "${RAW_DIR}" 2>/dev/null || true)" ]]; then
        echo "[fuxi-ops] Inbox missing for ${TARGET_DATE} but raw data exists; auto-running huitun-ingest"
        node "${FUXI_ROOT}/bin/fuxi.mjs" huitun-ingest --date "${TARGET_DATE}"
      fi
    fi
    if [[ ! -d "${FUXI_ROOT}/data/inbox/${TARGET_DATE}" ]]; then
      echo "ERROR: Missing inbox dir ${FUXI_ROOT}/data/inbox/${TARGET_DATE}" >&2
      exit 4
    fi
    SHARED_PROFILES_FILE="${FUXI_SHARED_PROFILES_PATH:-/root/apps/showme/server/data/shared/account-profiles.json}"
    if [[ -f "${SHARED_PROFILES_FILE}" ]]; then
      echo "[fuxi-ops] Syncing shared profiles from ${SHARED_PROFILES_FILE}"
      if ! node "${FUXI_ROOT}/bin/fuxi.mjs" sync-shared-profiles --snapshot "${SHARED_PROFILES_FILE}"; then
        echo "[fuxi-ops] WARNING: sync-shared-profiles failed; continuing with existing blogger profiles" >&2
      fi
    fi
    echo "[fuxi-ops] Running audit-inbox for ${TARGET_DATE}"
    node "${FUXI_ROOT}/bin/fuxi.mjs" audit-inbox --date "${TARGET_DATE}"
    echo "[fuxi-ops] Running plan-pool for ${TARGET_DATE}"
    node "${FUXI_ROOT}/bin/fuxi.mjs" plan-pool --date "${TARGET_DATE}"
    SYNTH_RC=0
    if [[ "${SKIP_SYNTH}" == "0" && "${FUXI_AUTO_SYNTHESIZE:-1}" != "0" ]]; then
      load_llm_env
      if [[ -n "${FUXI_LLM_API_KEY:-}" || -n "${DEEPSEEK_API_KEY:-}" ]]; then
        if ! run_synthesize_and_publish "${TARGET_DATE}"; then
          SYNTH_RC=$?
          echo "[fuxi-ops] ERROR: synthesize-daily failed (rc=${SYNTH_RC}); continuing dispatch/evolve" >&2
        fi
      else
        echo "[fuxi-ops] No LLM key found; skipping automatic synthesis for ${TARGET_DATE}"
      fi
    fi
    echo "[fuxi-ops] Running dispatch for ${NEXT_DAY} (inbox=${TARGET_DATE})"
    node "${FUXI_ROOT}/bin/fuxi.mjs" dispatch --date "${NEXT_DAY}" --inbox-date "${TARGET_DATE}"
    echo "[fuxi-ops] Running evolve for ${TARGET_DATE}"
    node "${FUXI_ROOT}/bin/fuxi.mjs" evolve --date "${TARGET_DATE}"
    echo "[fuxi-ops] Daily pipeline complete for ${TARGET_DATE} (next dispatch: ${NEXT_DAY}, synth_rc=${SYNTH_RC})"
    exit "${SYNTH_RC}"
    ;;

  publish)
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    echo "[fuxi-ops] Validating outbox for ${TARGET_DATE} (12/12 Stage 0 gates)"
    node "${FUXI_ROOT}/bin/fuxi.mjs" validate-outbox --date "${TARGET_DATE}" --stage0
    mkdir -p "${EXTERNAL_OUTBOX_DIR}/${TARGET_DATE}"
    rsync -a --exclude='.DS_Store' "${FUXI_ROOT}/outbox/${TARGET_DATE}/" "${EXTERNAL_OUTBOX_DIR}/${TARGET_DATE}/"
    echo "[fuxi-ops] Published ${TARGET_DATE} -> ${EXTERNAL_OUTBOX_DIR}/${TARGET_DATE}/"
    ;;

  *)
    usage
    exit 1
    ;;
esac
