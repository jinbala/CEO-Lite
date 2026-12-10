#!/usr/bin/env bash
# 每日备份（F9-11）：n8n 数据、工作流定义、计算模块数据卷；保留最近 7 份。
# .env 与 n8n 加密密钥不写进备份（F9-15）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEST="${ROOT}/backups"
LOG="${ROOT}/logs/backup.log"
STAMP="$(TZ=Asia/Shanghai date +%Y%m%d-%H%M%S)"
TMP="${DEST}/.backup-${STAMP}.tar.gz.part"
OUT="${DEST}/backup-${STAMP}.tar.gz"

mkdir -p "${DEST}" "$(dirname "${LOG}")"

paths=()
for p in data/n8n data/compute workflows deploy/docker-compose.yml; do
  if [ -e "${ROOT}/${p}" ]; then paths+=("${p}"); fi
done

log() {
  printf '{"time":"%s","level":"%s","module":"backup","event":"%s","detail":"%s"}\n' \
    "$(TZ=Asia/Shanghai date --iso-8601=seconds)" "$1" "$2" "$3" >> "${LOG}"
}

if [ ${#paths[@]} -eq 0 ]; then
  log error nothing_to_backup "no data paths"
  exit 1
fi

tar -czf "${TMP}" -C "${ROOT}" "${paths[@]}"

if ! tar -tzf "${TMP}" >/dev/null 2>&1; then
  log error corrupt_archive "${OUT}"
  rm -f "${TMP}"
  exit 1
fi

mv "${TMP}" "${OUT}"

# 保留最近 7 份
count=$(ls -1t "${DEST}"/backup-*.tar.gz 2>/dev/null | wc -l)
if [ "${count}" -gt 7 ]; then
  ls -1t "${DEST}"/backup-*.tar.gz | tail -n +8 | xargs -r rm -f
fi

size=$(du -h "${OUT}" | cut -f1)
log info backup_ok "${OUT} ${size}"
