# 部署（F9）

一条命令从零部署两个容器（K-10）：`deploy/` 下的 `docker-compose.yml` 与 `.env`。
当前已部署 n8n（容器 2）；桥接与计算服务（容器 1）的镜像在 P1 代码就绪后加入同一份 Compose。

```bash
# 服务器（bash）
cd deploy
cp .env.example .env      # 填真实值，密钥只放这里（G-05）
docker compose up -d --build
docker compose ps
```

- 时区固定 `Asia/Shanghai`（G-01）；n8n 只在内网访问并设口令（G-03）。
- 计算模块端口只绑定容器内网，调用带口令。
- 镜像版本固定，不用 `latest`（G-13）。
- 看门狗、备份脚本放在本机 crontab，不在容器里（F9-08）。

## 实际部署记录（2026-12-10）

- 服务器：`jin@192.168.1.113`（Ubuntu 24.04，Docker 29，Compose v2.40），项目目录 `/home/jin/ceo-lite`。
- n8n 镜像 `n8nio/n8n:2.50.8`。Docker Hub 直连不通，用镜像站拉取后打回原名：
  `docker pull docker.m.daocloud.io/n8nio/n8n:2.50.8 && docker tag docker.m.daocloud.io/n8nio/n8n:2.50.8 n8nio/n8n:2.50.8`
- 端口只绑定 `127.0.0.1:5678` 和 Tailscale `100.69.88.1:5678`，局域网 IP 和公网都不可达。
  管理入口：`http://100.69.88.1:5678/`（需要装 Tailscale）。
- 所有者账号已创建，邮箱和初始密码写在服务器 `deploy/.env` 的 `N8N_OWNER_EMAIL` / `N8N_OWNER_PASSWORD`（登录后请改密码）。
- 加密密钥 `N8N_ENCRYPTION_KEY` 只在 `deploy/.env`，不进备份（F9-15）。
- 数据卷：`data/n8n`（n8n 的 SQLite 与配置）、`data/files`（Webhook 上传文件）。
- 定时任务（用户 `jin` 的 crontab）：
  - 每 5 分钟 `deploy/scripts/watchdog.sh`，连续 2 次失败发告警群（需在 `.env` 填 `ALERT_WEBHOOK_URL`）。
  - 每天 03:30 `deploy/scripts/backup.sh`，备份 `data/n8n`、`data/compute`、`workflows`、Compose 文件，保留 7 份，备份前校验归档可读。
- 日志：`logs/watchdog.log`、`logs/backup.log`，每行一条 JSON。

## 飞书自建应用

4 个应用（A 运营、B 秘书、C 资料、S 系统）用 `tools/setup/create-feishu-app.mjs` 通过官方 SDK 的设备授权流程创建，
App ID 与 Secret 直接写入服务器 `deploy/.env`，不经过聊天和 Git（G-05）。重复创建前先确认是否已有应用。

```bash
# 在服务器上（依赖 setup/node_modules 里的 @larksuiteoapi/node-sdk）
docker run --rm --user 1000:1000 -v /home/jin/ceo-lite:/work -w /work/setup \
  node:22-bookworm-slim node create-feishu-app.mjs --role A --env /work/deploy/.env
```

已创建（2026-12-10）：应用 A 运营助理、B 秘书助理、C 资料助理、S 系统助手。
完整 App ID 与 Secret 只写在服务器 `deploy/.env`（`FEISHU_APP_<角色>_ID/SECRET`），文档和 Git 不记录（G-05）。
- 事件/回调订阅方式必须设为“长连接”，且要**在长连接客户端在线时保存**才生效；
  `tools/setup/set-subscription.mjs` 负责这一步，`tools/setup/publish-feishu-app.mjs` 负责发版。
- 用户在每个应用里的 open_id 不同，已全部写入 `.env` 的 `OWNER_OPEN_IDS`（A/B/C/S 各一个，逗号分隔）。
- 冒烟结果：A/B/C 的长连接均收到 `im.message.receive_v1` 事件；S 仅用于主动发消息，不接收对话。
