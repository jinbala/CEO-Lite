#!/usr/bin/env bash
# 用 backup.sh 生成的归档恢复（F9-17）。恢复前保留现有数据，失败时尽量回滚。
# .env 和 N8N_ENCRYPTION_KEY 不在归档内，必须由用户单独保存。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${RESTORE_COMPOSE_FILE:-${ROOT}/deploy/docker-compose.yml}"
SAFETY_ROOT="${RESTORE_SAFETY_DIR:-${ROOT}/backups/pre-restore}"

usage() {
  echo "Usage: $0 <backup-YYYYMMDD-HHMMSS.tar.gz>" >&2
  exit 2
}

[[ $# -eq 1 ]] || usage
ARCHIVE="$1"
[[ -f "${ARCHIVE}" ]] || { echo "Archive not found: ${ARCHIVE}" >&2; exit 1; }
command -v tar >/dev/null || { echo "tar is required" >&2; exit 1; }
command -v docker >/dev/null || { echo "docker is required" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "docker compose v2 is required" >&2; exit 1; }
[[ -f "${COMPOSE_FILE}" ]] || { echo "Compose file not found: ${COMPOSE_FILE}" >&2; exit 1; }
if [[ ! -f "${ROOT}/deploy/.env" ]]; then
  echo "Warning: deploy/.env is missing. Restore the original .env separately before starting services." >&2
fi

# Only accept paths produced by backup.sh; reject traversal, links and secrets.
manifest="$(tar -tzf "${ARCHIVE}")" || { echo "Archive is unreadable" >&2; exit 1; }
has_n8n=0
has_workflows=0
while IFS= read -r entry; do
  [[ -n "${entry}" ]] || continue
  [[ "${entry}" != /* && "/${entry}/" != *"/../"* ]] || { echo "Unsafe archive path: ${entry}" >&2; exit 1; }
  case "${entry}" in
    data/n8n|data/n8n/*) has_n8n=1 ;;
    workflows|workflows/*) has_workflows=1 ;;
    data/compute|data/compute/*|deploy/docker-compose.yml) ;;
    *) echo "Unexpected archive entry: ${entry}" >&2; exit 1 ;;
  esac
done <<< "${manifest}"
[[ ${has_n8n} -eq 1 ]] || { echo "Archive does not contain data/n8n" >&2; exit 1; }
[[ ${has_workflows} -eq 1 ]] || { echo "Archive does not contain workflows" >&2; exit 1; }
if grep -Eq '(^|/)\.env($|/)' <<< "${manifest}"; then
  echo "Archive contains .env or a nested .env; refusing to restore secrets from backup." >&2
  exit 1
fi
if tar -tvzf "${ARCHIVE}" | grep -E '^[lh]' >/dev/null; then
  echo "Archive links are not accepted" >&2
  exit 1
fi

STAMP="$(TZ=Asia/Shanghai date +%Y%m%d-%H%M%S)"
mkdir -p "${ROOT}/backups"
STAGE="$(mktemp -d "${ROOT}/backups/.restore-${STAMP}.XXXXXX")"
SAFETY="${SAFETY_ROOT}/${STAMP}"
mkdir -p "${SAFETY_ROOT}"
rollback_needed=0

rollback() {
  local target="$1"
  local saved="$2"
  if [[ -e "${saved}" ]]; then
    rm -rf -- "${target}"
    mkdir -p "$(dirname "${target}")"
    mv -- "${saved}" "${target}"
  fi
}
cleanup() {
  local code=$?
  if [[ ${code} -ne 0 && ${rollback_needed} -eq 1 ]]; then
    rollback "${ROOT}/workflows" "${SAFETY}/workflows"
    rollback "${ROOT}/data/compute" "${SAFETY}/data/compute"
    rollback "${ROOT}/data/n8n" "${SAFETY}/data/n8n"
    echo "Restore failed; previous state was rolled back where possible." >&2
    docker compose -f "${COMPOSE_FILE}" up -d || echo "Could not restart services after rollback; inspect Docker Compose manually." >&2
  fi
  rm -rf -- "${STAGE}"
  exit "${code}"
}
trap cleanup EXIT

tar -xzf "${ARCHIVE}" -C "${STAGE}"
mkdir -p "${SAFETY}/data"
rollback_needed=1
docker compose -f "${COMPOSE_FILE}" stop n8n compute

for rel in data/n8n data/compute workflows; do
  src="${STAGE}/${rel}"
  [[ -d "${src}" ]] || continue
  dst="${ROOT}/${rel}"
  saved="${SAFETY}/${rel}"
  mkdir -p "$(dirname "${dst}")" "$(dirname "${saved}")"
  if [[ -e "${dst}" ]]; then mv -- "${dst}" "${saved}"; fi
  mkdir -p "$(dirname "${dst}")"
  mv -- "${src}" "${dst}"
done
docker compose -f "${COMPOSE_FILE}" up -d
rollback_needed=0
echo "Restore complete. Previous data retained at: ${SAFETY}"
echo "Verify health: curl -fsS http://127.0.0.1:5678/healthz && curl -fsS http://127.0.0.1:8790/healthz"
echo "If services cannot decrypt n8n data, restore N8N_ENCRYPTION_KEY in deploy/.env from its separate safe copy."
