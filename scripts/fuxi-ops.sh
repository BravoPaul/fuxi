#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FUXI_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
EXTERNAL_OUTBOX_DIR="${EXTERNAL_OUTBOX_DIR:-/root/apps/external-results/fuxi/outbox}"

export TZ="${TZ:-Asia/Shanghai}"
TODAY="$(date +%Y-%m-%d)"

cd "${FUXI_ROOT}"

usage() {
  cat <<'EOF'
Usage: scripts/fuxi-ops.sh <command> [args]

Commands:
  status                               Show auth presence, health, last-run, cursor, latest inbox/outbox
  health [--smoke-no-auth]             Check Huitun login state & headless Chromium (exit 0/2/3/4)
  probe-xhr [--wait N] [--url URLs]    Discover real Huitun XHR endpoints (sanitized)
  harvest [morning|afternoon|night|all] [--date YYYY-MM-DD] [--limit N] [--dry-run] [--tasks a,b]
  ingest [--date YYYY-MM-DD] [--raw-dir DIR]
  run-daily [--date YYYY-MM-DD]        Run audit-inbox -> plan-pool -> dispatch (next day) -> evolve
  publish [--date YYYY-MM-DD]          Run validate-outbox (12/12 gates) & rsync to external-results
EOF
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
    if [[ -f "${FUXI_ROOT}/data/harvester/endpoints-config.json" ]]; then
      node -e 'const c=require("./data/harvester/endpoints-config.json"); console.log("ENDPOINTS_CALIBRATED=" + Boolean(c.calibrated));'
    else
      echo "ENDPOINTS_CALIBRATED=false (missing endpoints-config.json)"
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
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    exec node "${FUXI_ROOT}/bin/fuxi.mjs" huitun-run --shift "${SHIFT}" --date "${TARGET_DATE}" "$@"
    ;;

  ingest)
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    exec node "${FUXI_ROOT}/bin/fuxi.mjs" huitun-ingest --date "${TARGET_DATE}" "$@"
    ;;

  run-daily)
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    NEXT_DAY="$(next_date "${TARGET_DATE}")"
    if [[ ! -d "${FUXI_ROOT}/data/inbox/${TARGET_DATE}" ]]; then
      echo "ERROR: Missing inbox dir ${FUXI_ROOT}/data/inbox/${TARGET_DATE}" >&2
      exit 4
    fi
    echo "[fuxi-ops] Running audit-inbox for ${TARGET_DATE}"
    node "${FUXI_ROOT}/bin/fuxi.mjs" audit-inbox --date "${TARGET_DATE}"
    echo "[fuxi-ops] Running plan-pool for ${TARGET_DATE}"
    node "${FUXI_ROOT}/bin/fuxi.mjs" plan-pool --date "${TARGET_DATE}"
    echo "[fuxi-ops] Running dispatch for ${NEXT_DAY} (inbox=${TARGET_DATE})"
    node "${FUXI_ROOT}/bin/fuxi.mjs" dispatch --date "${NEXT_DAY}" --inbox-date "${TARGET_DATE}"
    echo "[fuxi-ops] Running evolve for ${TARGET_DATE}"
    node "${FUXI_ROOT}/bin/fuxi.mjs" evolve --date "${TARGET_DATE}"
    echo "[fuxi-ops] Daily pipeline complete for ${TARGET_DATE} (next dispatch: ${NEXT_DAY})"
    ;;

  publish)
    TARGET_DATE="$(parse_date_arg "${TODAY}" "$@")"
    echo "[fuxi-ops] Validating outbox for ${TARGET_DATE} (12/12 gates)"
    node "${FUXI_ROOT}/bin/fuxi.mjs" validate-outbox --date "${TARGET_DATE}"
    mkdir -p "${EXTERNAL_OUTBOX_DIR}/${TARGET_DATE}"
    rsync -a --exclude='.DS_Store' "${FUXI_ROOT}/outbox/${TARGET_DATE}/" "${EXTERNAL_OUTBOX_DIR}/${TARGET_DATE}/"
    echo "[fuxi-ops] Published ${TARGET_DATE} -> ${EXTERNAL_OUTBOX_DIR}/${TARGET_DATE}/"
    ;;

  *)
    usage
    exit 1
    ;;
esac
