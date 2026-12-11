# 店小秘自动导出框架（F10）

本目录目前实现可运行的文件上传与定时框架，不包含原始 Playwright 页面操作、下载选择器或 ZIP 分片打包代码：工作区内仅有旧改造说明，没有 `scripts/dxm-auto-export` 源脚本，无法安全移植这些行为。将已由原导出程序生成的四类文件放在 `EXPORT_DIR` 后，可以运行 `node export-script/index.mjs` 上传，或运行 `node export-script/worker.mjs` 在北京时间每日 06:00 后上传一次（晚开机会立即补传已有文件）。窗口计算函数覆盖“前 7 天到昨天”；浏览器导出环节需原脚本接入后才能应用此范围。

配置通过环境变量读取：

- `EXPORT_WEBHOOK_URL`：文件接收 Webhook。
- `EXPORT_SHARED_TOKEN`：共享口令，以 `x-bridge-token` 头发送。
- `EXPORT_STATUS_WEBHOOK_URL`：可选状态 Webhook。
- `EXPORT_DIR`：待上传文件目录，默认 `D:\`。
- `EXPORT_UPLOAD_ATTEMPTS`：最多尝试次数，默认 5。
- `EXPORT_RETRY_BASE_MS`：指数退避基数毫秒，默认 1000。

上传按文件表单字段 `file`、`fileName`、`source=auto` 发送 multipart/form-data；带内容 SHA-256 的 `idempotency-key`，脚本不自行去重，重复/重叠上传仍须由导入端幂等处理。上传地址、认证头、multipart 字段及状态 Webhook 的精确契约，当前需求文字未定义完整。现有 `[F2] 导入.json` 仍要求 `kind` 与 `contentBase64` JSON，且依据 `x-bridge-token` 鉴权；它与 F10-07“弃用旧 JSON/base64 协议”冲突。按要求不改 workflow JSON，因此本框架的 multipart 请求**不能声称与当前 workflow 兼容**，须待 n8n 接收契约确认后端到端联调。状态事件字段亦须与 n8n 接收端确认。

运行测试：`node --test export-script/tests/*.test.mjs`。

上传传输与定时器本地可测；店小秘登录/验证码识别、可视浏览器重新登录、按钮选择器、原生 XLSX 导出与库存 ZIP 生成，以及真实 n8n Webhook 接收、状态提醒和导入幂等，必须在已登录 Windows、店小秘及真实/隔离 Webhook 环境验证。以上均未在本次工作中验证。自动化出现问题时仍可手动导出并通过 n8n 表单上传。
