#!/usr/bin/env bash
# 每日备份（F9-11～13）：n8n 数据、工作流定义、计算模块数据卷；保留最近 7 份。
# 先写 .part，tar 校验通过后才原子改名；失败时保留未校验的 .part（F9-12）。
# .env 与 n8n 加密密钥不写进备份（F9-15）；本地成功后调用 cloud-upload.sh（F9-13）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEST="${BACKUP_DIR:-${ROOT}/backups}"
LOG="${BACKUP_LOG:-${ROOT}/logs/backup.log}"
KEEP="${BACKUP_KEEP:-7}"
STAMP="$(TZ=Asia/Shanghai date +%Y%m%d-%H%M%S)"
TMP="${DEST}/.backup-${STAMP}-$$.tar.gz.part"
OUT="${DEST}/backup-${STAMP}.tar.gz"
CLOUD_UPLOAD="${CLOUD_UPLOAD_SCRIPT:-${ROOT}/deploy/scripts/cloud-upload.sh}"

case "${KEEP}" in
  ''|*[!0-9]*) KEEP=7 ;;
esac
[ "${KEEP}" -ge 1 ] || KEEP=7

mkdir -p "${DEST}" "$(dirname "${LOG}")"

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
  printf '{"time":"%s","level":"%s","module":"backup","event":"%s","detail":"%s"}\n' \
    "$(TZ=Asia/Shanghai date --iso-8601=seconds)" "$1" "$2" "$(json_escape "$3")" >> "${LOG}"
}

# 幂等：同一时间只允许一份备份在跑，重复触发直接安全退出。
if command -v flock >/dev/null 2>&1; then
  exec 9>"${DEST}/.backup.lock"
  if ! flock -n 9; then
    log warn skipped_locked "another backup is running"
    exit 0
  fi
fi

paths=()
for p in data/n8n data/compute workflows deploy/docker-compose.yml; do
  if [ -e "${ROOT}/${p}" ]; then paths+=("${p}"); fi
done

if [ ${#paths[@]} -eq 0 ]; then
  log error nothing_to_backup "no data paths"
  exit 1
fi

# tar 失败时保留 .part，便于人工判断；不删除未校验文件。
if ! tar -czf "${TMP}" -C "${ROOT}" "${paths[@]}"; then
  log error archive_failed "${TMP}"
  exit 1
fi

if ! tar -tzf "${TMP}" >/dev/null 2>&1; then
  log error corrupt_archive "${TMP}"
  exit 1
fi
if ! tar -tzf "${TMP}" | grep -Eq '^data/n8n(/|$)'; then
  log error missing_n8n_data "${TMP}"
  exit 1
fi
if tar -tzf "${TMP}" | grep -Eq '(^|/)\.env($|/)'; then
  log error secret_in_archive "${TMP}"
  exit 1
fi

mv -f "${TMP}" "${OUT}"

# 保留最近 7 份（文件名含时间戳，按名称倒序即按时间倒序）。
find "${DEST}" -maxdepth 1 -type f -name 'backup-*.tar.gz' -printf '%f\n' \
  | sort -r | tail -n +$((KEEP + 1)) \
  | while IFS= read -r old; do
      [ -n "${old}" ] && rm -f -- "${DEST}/${old}"
    done

size="$(du -h "${OUT}" | cut -f1)"
log info backup_ok "${OUT} ${size}"

cloud_status=0
if [ "${BACKUP_CLOUD_ENABLED:-1}" != "0" ]; then
  if [ -f "${CLOUD_UPLOAD}" ]; then
    if ! BACKUP_FILE="${OUT}" BACKUP_CLOUD_KEEP="${BACKUP_CLOUD_KEEP:-7}" \
      bash "${CLOUD_UPLOAD}" >> "${LOG}" 2>&1; then
      cloud_status=1
      log error cloud_upload_failed "${OUT}"
    else
      log info cloud_upload_ok "${OUT}"
    fi
  else
    cloud_status=1
    log error cloud_upload_missing "${CLOUD_UPLOAD}"
  fi
fi

exit "${cloud_status}"
