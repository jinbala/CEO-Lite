#!/usr/bin/env bash
# 把最新一份已校验的本地备份上传到飞书云空间私有文件夹（F9-13）。
# 使用系统应用（S）的 tenant_access_token，不再依赖 rclone。
# 必填：FEISHU_APP_S_ID、FEISHU_APP_S_SECRET、FEISHU_BACKUP_FOLDER_TOKEN。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEST="${BACKUP_DIR:-${ROOT}/backups}"
UPLOADER="${FEISHU_UPLOAD_SCRIPT:-${ROOT}/deploy/scripts/feishu-upload.mjs}"
KEEP="${BACKUP_CLOUD_KEEP:-7}"

for name in FEISHU_APP_S_ID FEISHU_APP_S_SECRET FEISHU_BACKUP_FOLDER_TOKEN; do
  if [ -z "${!name:-}" ]; then
    echo "缺少 ${name}（从服务器 deploy/.env 注入，不要写入仓库或命令行历史）。" >&2
    exit 2
  fi
done
command -v node >/dev/null 2>&1 || { echo "node is required" >&2; exit 1; }
[ -f "${UPLOADER}" ] || { echo "Uploader not found: ${UPLOADER}" >&2; exit 1; }
[ -d "${DEST}" ] || { echo "Backup directory not found: ${DEST}" >&2; exit 1; }

latest="$(find "${DEST}" -maxdepth 1 -type f -name 'backup-*.tar.gz' -printf '%f\n' 2>/dev/null \
  | sort -r | head -n 1)"
[ -n "${latest}" ] || { echo "No local backup archive found in ${DEST}" >&2; exit 1; }
archive="${DEST}/${latest}"
tar -tzf "${archive}" >/dev/null || { echo "Newest archive failed verification: ${archive}" >&2; exit 1; }

node "${UPLOADER}" --file "${archive}" --keep "${KEEP}"
