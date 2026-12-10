#!/usr/bin/env bash
# 同一容器内跑计算模块与桥接进程；任一退出就整体退出，交给 Docker 重启（F9-04）。
set -e

node dist/compute/src/server/main.js &
compute_pid=$!

node dist/bridge/src/main.js &
bridge_pid=$!

shutdown() {
  kill -TERM "$compute_pid" "$bridge_pid" 2>/dev/null || true
  wait "$compute_pid" "$bridge_pid" 2>/dev/null || true
  exit "${1:-0}"
}
trap shutdown TERM INT

# 等第一个退出的进程；把它的退出码传出去，方便看门狗和 docker 记录失败原因。
wait -n "$compute_pid" "$bridge_pid"
code=$?
shutdown "$code"
