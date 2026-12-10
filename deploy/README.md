# 部署（F9）

一条命令从零部署两个容器（K-10）：`deploy/` 下的 `docker-compose.yml` 与 `.env`。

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
