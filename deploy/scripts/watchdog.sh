#!/usr/bin/env bash
# 看门狗（F9-08、F9-10）：本机 cron 每 5 分钟运行一次，不放在容器里。
# 检查 n8n 与 compute 两个 /healthz；连续 N 次异常才发一次告警群，恢复后再发一条。
# 磁盘剩余低于阈值也告警，恢复后补一条。所有地址、阈值、Webhook 都从环境变量读取。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOG="${WATCHDOG_LOG:-${ROOT}/logs/watchdog.log}"
STATE="${WATCHDOG_STATE_FILE:-${ROOT}/data/watchdog.state}"
N8N_HEALTH_URL="${N8N_HEALTH_URL:-http://127.0.0.1:5678/healthz}"
COMPUTE_HEALTH_URL="${COMPUTE_HEALTH_URL:-http://127.0.0.1:8790/healthz}"
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"
ALERT_AFTER="${WATCHDOG_ALERT_AFTER_FAILURES:-2}"
DISK_THRESHOLD_GB="${DISK_THRESHOLD_GB:-20}"
DISK_PATH="${WATCHDOG_DISK_PATH:-${ROOT}}"

case "${ALERT_AFTER}" in
  ''|*[!0-9]*) ALERT_AFTER=2 ;;
esac
[ "${ALERT_AFTER}" -ge 1 ] || ALERT_AFTER=2
case "${DISK_THRESHOLD_GB}" in
  ''|*[!0-9]*) DISK_THRESHOLD_GB=20 ;;
esac

mkdir -p "$(dirname "${LOG}")" "$(dirname "${STATE}")"

json_escape() {
  local text="$1"
  text="${text//\\/\\\\}"
  text="${text//\"/\\\"}"
  text="${text//$'\n'/\\n}"
  text="${text//$'\r'/\\r}"
  text="${text//$'\t'/\\t}"
  printf '%s' "${text}"
}

log() {
  printf '{"time":"%s","level":"%s","module":"watchdog","event":"%s","detail":"%s"}\n' \
    "$(TZ=Asia/Shanghai date --iso-8601=seconds)" "$1" "$2" "$(json_escape "$3")" >> "${LOG}"
}

notify() {
  local text="$1"
  if [ -z "${ALERT_WEBHOOK_URL}" ]; then
    log warn notify_skipped "ALERT_WEBHOOK_URL empty: ${text}"
    return 0
  fi
  local payload
  payload="$(printf '{"msg_type":"text","content":{"text":"%s"}}' "$(json_escape "${text}")")"
  if ! curl -fsS -m 8 -H 'Content-Type: application/json' -d "${payload}" \
    "${ALERT_WEBHOOK_URL}" >/dev/null 2>&1; then
    log error notify_failed "${text}"
  fi
}

state_get() {
  local key="$1" fallback="$2" value=""
  if [ -f "${STATE}" ]; then
    value="$(sed -n "s/^${key}=\([0-9][0-9]*\)$/\1/p" "${STATE}" 2>/dev/null | tail -n 1)"
  fi
  if [ -n "${value}" ]; then printf '%s' "${value}"; else printf '%s' "${fallback}"; fi
}

state_write() {
  local tmp="${STATE}.tmp.$$"
  printf 'failures=%s\nalerting=%s\ndisk_alerting=%s\n' "$1" "$2" "$3" > "${tmp}" \
    && mv -f "${tmp}" "${STATE}"
}

healthy=1
for target in "n8n:${N8N_HEALTH_URL}" "compute:${COMPUTE_HEALTH_URL}"; do
  name="${target%%:*}"
  url="${target#*:}"
  if curl -fsS -m 5 "${url}" >/dev/null 2>&1; then
    log info check_ok "${name} ${url}"
  else
    healthy=0
    log warn check_failed "${name} ${url}"
  fi
done

failures="$(state_get failures 0)"
alerting="$(state_get alerting 0)"
if [ "${healthy}" -eq 1 ]; then
  if [ "${alerting}" -eq 1 ]; then
    notify "CEO-Lite 恢复正常：n8n 与 compute 健康检查均已通过。"
    log info recovered "n8n and compute health ok"
  else
    log info healthy "n8n and compute health ok"
  fi
  failures=0
  alerting=0
else
  failures=$((failures + 1))
  if [ "${alerting}" -eq 0 ] && [ "${failures}" -ge "${ALERT_AFTER}" ]; then
    notify "CEO-Lite 告警：健康检查连续 ${failures} 次异常（n8n=${N8N_HEALTH_URL}，compute=${COMPUTE_HEALTH_URL}）。"
    log error alert "failures=${failures}"
    alerting=1
  else
    log warn unhealthy "failures=${failures} alerting=${alerting}"
  fi
fi

disk_alerting="$(state_get disk_alerting 0)"
free_gb=""
if command -v df >/dev/null 2>&1; then
  free_gb="$(df -Pk "${DISK_PATH}" 2>/dev/null | awk 'NR==2 {printf "%d", $4 / 1024 / 1024}')"
fi
if [[ "${free_gb}" =~ ^[0-9]+$ ]]; then
  if [ "${free_gb}" -lt "${DISK_THRESHOLD_GB}" ]; then
    if [ "${disk_alerting}" -eq 0 ]; then
      notify "CEO-Lite 告警：磁盘剩余 ${free_gb}GB，低于阈值 ${DISK_THRESHOLD_GB}GB（${DISK_PATH}）。"
      log error disk_low "free_gb=${free_gb} threshold_gb=${DISK_THRESHOLD_GB}"
      disk_alerting=1
    else
      log warn disk_low_ongoing "free_gb=${free_gb} threshold_gb=${DISK_THRESHOLD_GB}"
    fi
  else
    if [ "${disk_alerting}" -eq 1 ]; then
      notify "CEO-Lite 磁盘空间已恢复：剩余 ${free_gb}GB（阈值 ${DISK_THRESHOLD_GB}GB）。"
      log info disk_recovered "free_gb=${free_gb}"
    fi
    disk_alerting=0
  fi
else
  log warn disk_check_skipped "path=${DISK_PATH}"
fi

state_write "${failures}" "${alerting}" "${disk_alerting}"
exit 0
