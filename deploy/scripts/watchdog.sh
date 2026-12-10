#!/usr/bin/env bash
# 看门狗（F9-08）：每 5 分钟检查 n8n 健康地址；连续 2 次异常发告警群，恢复后再发一条。
# 不放在容器里；告警 Webhook 为空时只写日志。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOG="${ROOT}/logs/watchdog.log"
STATE="${ROOT}/data/watchdog.failures"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:5678/healthz}"
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"

mkdir -p "$(dirname "${LOG}")" "$(dirname "${STATE}")"

log() {
  printf '{"time":"%s","level":"%s","module":"watchdog","event":"%s","detail":"%s"}\n' \
    "$(TZ=Asia/Shanghai date --iso-8601=seconds)" "$1" "$2" "$3" >> "${LOG}"
}

notify() {
  local text="$1"
  if [ -n "${ALERT_WEBHOOK_URL}" ]; then
    curl -fsS -m 8 -H 'Content-Type: application/json' \
      -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"${text}\"}}" \
      "${ALERT_WEBHOOK_URL}" >/dev/null || log error notify_failed "${text}"
  else
    log warn notify_skipped "ALERT_WEBHOOK_URL empty: ${text}"
  fi
}

failures=0
if [ -f "${STATE}" ]; then failures=$(cat "${STATE}" 2>/dev/null || echo 0); fi

if curl -fsS -m 5 "${HEALTH_URL}" >/dev/null 2>&1; then
  if [ "${failures}" -ge 2 ]; then
    notify "CEO-Lite 恢复正常：n8n 健康检查已通过。"
    log info recovered "health ok"
  else
    log info healthy "health ok"
  fi
  echo 0 > "${STATE}"
else
  failures=$((failures + 1))
  echo "${failures}" > "${STATE}"
  log warn unhealthy "failures=${failures}"
  if [ "${failures}" -eq 2 ]; then
    notify "CEO-Lite 告警：n8n 连续 2 次健康检查失败（${HEALTH_URL}）。"
  fi
fi
