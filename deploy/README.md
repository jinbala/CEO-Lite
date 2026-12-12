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

## 实际部署记录（2026-12-12 迁移）

- 服务器：`cin@192.168.1.115`（Ubuntu 24.04，8 核 / 5.8 GB，Docker 29.1.3，Compose v2.40.3），项目目录 `/home/cin/ceo-lite`。
  旧机 `jin@192.168.1.113` 已下线，不再作为部署目标。
- 本机 SSH 别名：`ssh cin`（HostName 192.168.1.115，User cin，密钥 `~/.ssh/id_ed25519`）。
- 对外入口走 Tailscale：`https://cin.tail135607.ts.net/`，n8n 端口仍只绑 `127.0.0.1:5678`。
- 迁移后 n8n 里遗留同名工作流副本（最多 4 份），已按“同名保留最新一份”清理，现共 19 条且全部激活。

## 首次部署记录（2026-12-10，旧机）

- 服务器：`jin@192.168.1.113`（Ubuntu 24.04，Docker 29，Compose v2.40），项目目录 `/home/jin/ceo-lite`。
- n8n 镜像 `n8nio/n8n:2.50.8`。Docker Hub 直连不通，用镜像站拉取后打回原名：
  `docker pull docker.m.daocloud.io/n8nio/n8n:2.50.8 && docker tag docker.m.daocloud.io/n8nio/n8n:2.50.8 n8nio/n8n:2.50.8`
- 端口只绑定 `127.0.0.1:5678` 和 Tailscale `100.69.88.1:5678`，局域网 IP 和公网都不可达。
  管理入口：`http://100.69.88.1:5678/`（需要装 Tailscale）。
- 所有者账号已创建，邮箱和初始密码写在服务器 `deploy/.env` 的 `N8N_OWNER_EMAIL` / `N8N_OWNER_PASSWORD`（登录后请改密码）。
- 加密密钥 `N8N_ENCRYPTION_KEY` 只在 `deploy/.env`，不进备份（F9-15）。
- 数据卷：`data/n8n`（n8n 的 SQLite 与配置）、`data/files`（Webhook 上传文件）。
- 日志：`logs/watchdog.log`、`logs/backup.log`，每行一条 JSON。

## 运维脚本环境变量

以下变量从服务器 `deploy/.env` 注入，不写入仓库、cron 命令行或日志：

| 变量 | 脚本 | 说明 |
| --- | --- | --- |
| `N8N_HEALTH_URL` | watchdog | n8n 健康地址，默认 `http://127.0.0.1:5678/healthz` |
| `COMPUTE_HEALTH_URL` | watchdog | 计算模块健康地址，默认 `http://127.0.0.1:8790/healthz` |
| `WATCHDOG_ALERT_AFTER_FAILURES` | watchdog | 连续异常多少次才告警，默认 2 |
| `DISK_THRESHOLD_GB` | watchdog | 磁盘剩余告警阈值，默认 20（严格低于才告警） |
| `WATCHDOG_DISK_PATH` | watchdog | 检查的磁盘路径，默认项目目录 |
| `ALERT_WEBHOOK_URL` | watchdog | 告警群自定义机器人 Webhook；为空时只写日志 |
| `BACKUP_DIR` / `BACKUP_KEEP` | backup | 备份目录与本地保留份数，默认 `backups` / 7 |
| `FEISHU_APP_S_ID` / `FEISHU_APP_S_SECRET` | cloud-upload | 系统应用（S）凭据，用于 tenant_access_token |
| `FEISHU_BACKUP_FOLDER_TOKEN` | cloud-upload | 飞书云空间私有文件夹 token |
| `FEISHU_BASE_URL` | cloud-upload | 默认 `https://open.feishu.cn` |
| `BACKUP_CLOUD_KEEP` | cloud-upload | 云端保留份数，默认 7 |

## 定时任务（本机 crontab）

看门狗每 5 分钟检查 n8n 与 compute 两个 `/healthz`；任一连续 2 次异常发一次告警群，恢复后再发一条。磁盘剩余低于 20 GB 也告警并在恢复后补一条。状态文件默认为 `data/watchdog.state`。

```cron
*/5 * * * * cd /home/jin/ceo-lite && set -a && . deploy/.env && set +a && bash deploy/scripts/watchdog.sh >> logs/watchdog.log 2>&1
30 3 * * *  cd /home/jin/ceo-lite && set -a && . deploy/.env && set +a && bash deploy/scripts/backup.sh >> logs/backup.log 2>&1
```

`backup.sh` 默认在本地成功后调用 `cloud-upload.sh`；临时只做本地备份可设 `BACKUP_CLOUD_ENABLED=0`。

## 备份与云端上传（F9-11～13）

`backup.sh` 归档 `data/n8n`、`data/compute`、`workflows` 与 `deploy/docker-compose.yml`，写入 `backups/.backup-<时间戳>-<pid>.tar.gz.part`。只有 `tar -tzf` 校验通过且确认不含 `.env` 后才原子改名；失败时保留未校验的 `.part`，不删除（F9-12）。成功后按文件名保留最近 7 份。重复运行是安全的；`flock` 可用时同一时间只允许一个备份。

`cloud-upload.sh` 取本地最新一份已校验归档，调用 `deploy/scripts/feishu-upload.mjs`：先用 S 应用换 `tenant_access_token`，再以 multipart 调用 `POST /open-apis/drive/v1/files/upload_all` 上传到 `FEISHU_BACKUP_FOLDER_TOKEN` 指定的私有文件夹，最后按 `backup-YYYYMMDD-HHMMSS.tar.gz` 保留最近 7 份。同名文件已存在时跳过上传，保证幂等；只清理匹配该命名的旧备份。

服务器上验证：

```bash
cd /home/jin/ceo-lite
bash deploy/scripts/backup.sh
node deploy/scripts/feishu-upload.mjs --file backups/backup-YYYYMMDD-HHMMSS.tar.gz --keep 7
```

飞书应用需具备云空间文件上传/删除权限，文件夹 token 从该私有文件夹链接获取。令牌、App Secret 只放在 `deploy/.env`，不要放进 README、cron 或聊天。

## Windows 下载副本（F9-14，可选）

`windows-download-backup.ps1` 仍按 rclone remote 工作；它只适合另有一份 rclone 可访问的云端副本。若备份只存在飞书云空间，请直接在飞书界面下载，或先由服务器另存到 rclone 可访问的位置；本文不声称该脚本已连通飞书云空间。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\scripts\windows-download-backup.ps1 -RemoteName personal-drive
```

脚本下载云端名称最新的备份，校验 `tar` 可读后保存至仓库旁的 `backups/`，本地保留 14 份。首次运行应在 PowerShell 窗口手动执行并检查结果，再配置计划任务。这是额外副本，不是恢复的唯一来源。

## 多维表格周导出（F9-16）

每周在飞书界面手动导出多维表格为 CSV/XLSX（或 JSON），再用 PowerShell 传到服务器；服务器侧跨格式保留最新 4 份：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\deploy\scripts\windows-export-bitable.ps1 `
  -InputFile 'C:\Exports\bitable.xlsx' -SshTarget jin@your-server
```

先在 Windows 计划任务中配置每周运行一次；`SshTarget` 用 SSH 主机别名/账户并配置密钥登录，不要把密码写入脚本。默认服务器目录为 `/home/jin/ceo-lite/data/exports/bitable`，可用 `-RemoteDirectory` 覆盖。导出完成后检查服务器目录中的文件与更新时间。脚本不上传密钥，也不读取云端凭据。

## 重启（服务器 bash）

以下命令在项目目录执行。重启只重启容器，不删除持久数据：

```bash
cd /home/jin/ceo-lite
docker compose -f deploy/docker-compose.yml ps
docker compose -f deploy/docker-compose.yml restart
docker compose -f deploy/docker-compose.yml ps
docker compose -f deploy/docker-compose.yml logs --tail=100 n8n compute
```

## 恢复（服务器 bash）

恢复会停止 n8n/compute，把现有 `data/n8n`、`data/compute`、`workflows` 移到 `backups/pre-restore/<时间戳>/`，替换为归档内容后启动；失败时尽量回滚。恢复前确认归档可读，并确认 `deploy/.env` 和 `N8N_ENCRYPTION_KEY` 有独立安全副本（两者不在备份中）：

```bash
cd /home/jin/ceo-lite
tar -tzf backups/backup-YYYYMMDD-HHMMSS.tar.gz >/dev/null
bash deploy/scripts/restore.sh backups/backup-YYYYMMDD-HHMMSS.tar.gz
docker compose -f deploy/docker-compose.yml ps
curl -fsS http://127.0.0.1:5678/healthz
curl -fsS http://127.0.0.1:8790/healthz
```

## 恢复（Windows PowerShell）

Windows 本机不要直接解压覆盖服务器的 Linux Docker 数据卷。用 PowerShell 把归档复制到服务器，再通过 SSH 在服务器执行同一 Bash 恢复脚本：

```powershell
$server = 'jin@your-server'
$project = '/home/jin/ceo-lite'
$archive = 'backup-YYYYMMDD-HHMMSS.tar.gz'
scp ".\backups\$archive" "${server}:$project/backups/"
ssh $server "cd $project && tar -tzf backups/$archive >/dev/null && bash deploy/scripts/restore.sh backups/$archive && docker compose -f deploy/docker-compose.yml ps"
```

恢复后可再从服务器取回一份归档做离线核对（不用于本机覆盖）：

```powershell
scp "${server}:$project/backups/$archive" .\backups\
tar -tzf ".\backups\$archive"
```

首次实际恢复必须安排维护窗口并人工验证工作流、计算服务健康检查和关键数据；仓库脚本/说明本身不代表已经对生产环境做过恢复演练。恢复耗时和验收结果应由有服务器访问权限的运维人员记录。

## 当前自动化边界

- 服务器 crontab 安装、飞书 S 应用云空间权限与私有文件夹 token、Windows 计划任务、SSH 访问配置、飞书界面导出及生产恢复演练均需运维人员在有权限的机器上完成。
- 密钥、`.env`、n8n 加密密钥均不进备份；若丢失，归档中的加密凭据无法解密。
- 本机 `backup.sh` 范围为 `data/n8n`、`data/compute`、`workflows` 与 Compose 文件；单独挂载的 `data/files` 不在归档范围内。若该目录有必须保留的用户上传文件，应另行纳入经过验证的备份方案。

## 飞书自建应用

先在飞书开发者后台检查是否已有对应角色的应用；需要新增时，由有权限的人员手动创建企业自建应用并启用机器人，按租户策略提交管理员审批及发布。`tools/setup/create-feishu-app.mjs` 不创建应用、不验证凭据，也不访问飞书 API；它只把指定角色的凭据保存到本地环境文件。

用 `--help` 查看 A（运营）、B（秘书）、C（资料）、S（系统）的完整租户权限、事件和回调清单，并在控制台按角色配置：A/B/C 订阅 `im.message.receive_v1` 事件和 `card.action.trigger` 回调；S 不订阅事件或回调。P-1 需先手动准备系统应用及两个获授权且与生产隔离的测试应用；历史生产部署记录不能替代测试证据。

```bash
# 在 Linux/macOS 上，从仓库根目录运行（Node.js 22+，不需要安装 SDK）
node tools/setup/create-feishu-app.mjs --help
node tools/setup/create-feishu-app.mjs --role A --env /path/to/target/.env
```

确认目标文件和角色（测试使用隔离目录，生产用 `deploy/.env`）。按终端提示直接输入 App ID、App Secret，两项均不回显。不要放入命令行、环境变量、聊天或 Git，也不要通过管道或重定向输入（G-05）。保存会在文件锁内以 `0600` 原子替换目标文件，仅更新该角色的凭据；`Ctrl+C` 可在输入时取消。

历史部署记录（2026-12-10）：应用 A 运营助理、B 秘书助理、C 资料助理、S 系统助手已创建；该记录不是本工具的验证结果。
完整 App ID 与 Secret 只写在服务器 `deploy/.env`（`FEISHU_APP_<角色>_ID/SECRET`），文档和 Git 不记录（G-05）。
- 事件/回调订阅方式必须设为“长连接”，且要**在长连接客户端在线时保存**才生效；
  `tools/setup/set-subscription.mjs` 负责这一步，`tools/setup/publish-feishu-app.mjs` 负责发版。
- 用户在每个应用里的 open_id 不同，已全部写入 `.env` 的 `OWNER_OPEN_IDS`（A/B/C/S 各一个，逗号分隔）。
- 冒烟结果：A/B/C 的长连接均收到 `im.message.receive_v1` 事件；S 仅用于主动发消息，不接收对话。
