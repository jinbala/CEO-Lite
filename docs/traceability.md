# 追溯矩阵（Z-05）

以 [最终需求文档 V1.0](../最终需求文档.md) 为唯一规格。下表核对当前工作树（含尚未提交的文件），不推断其部署状态。每期结束须覆盖本期所有需求；**编号已登记不等于需求已完成**，没有对应测试或验收证据不算完成。

- **已有 / 部分**：仅说明对应代码、静态配置、导出或用例可定位；不是测试通过或验收通过。`tests/server/app.test.ts` 使用注入替身，桥接测试也不等于实际飞书交互；真实文件集成测试缺本机样例时会跳过。
- **缺失**：没有找到要求的实现、可执行用例、记录或产物。**阻塞**：已知缺件或接线问题使该项不能完整验收。**未执行**：本次未执行，仓库也未见足以确认该项通过的执行记录；不否定仓库外可能存在的记录。**不在范围**：规格明确不做。
- [验收清单](../tests/acceptance/README.md)列出 50 条 AC 的重跑步骤与判据，`tests/acceptance/regression-cases.md` 提供 F7/F8 回归题，`tests/acceptance/verify-traceability.ts` 检查编号和追溯链接。它们是验收设计与静态检查，不代表业务 AC 已实测通过。
- 下列工作流为本地 JSON 导出，当前 19 个均 `active: true`，触发器和子流程连接已完成静态核对。`active` 只是导出字段，仓库仍没有 n8n 导入/发布记录，不能证明运行实例已生效；`tools/deploy/import-workflows.mjs` 是导入/解析子流程 ID 的工具，不是部署执行记录。

## 功能需求与工程落点（§6）

| 编号 | 代码 / 工作流与状态 | 已有测试或缺口 | 关联 AC（状态见下节） |
|---|---|---|---|
| F1-01、F1-02、F1-06、F1-07、EP-F1-01 | 部分：`workflows/[子] 任务.json` 有飞书任务创建/完成/查询分支；当前查通用任务首页，不按「今日待办」清单，不分页；缺清单缺失、无权限与空结果的区分，F7 未接上任务。见 `bridge/README.md` 的 F1 约定。 | 缺 M-05 工作流测试和真实任务清单验证。 | AC-F1-1、AC-F1-4 |
| F1-03、F1-04、F1-05、EP-F1-02 | 部分：任务子流程接收标题、描述、截止和提醒，含 30 分钟回退；缺清单 ID、优先级前缀与默认提醒的统一配置和来源规范。 | 缺默认值、覆盖值、描述格式和手机提醒用例结果。 | AC-F1-2、AC-F1-3 |
| F1-08、EP-F1-03、EP-F1-04、EP-F1-05、EP-F1-06 | 缺失：秘书任务抽取与入口契约、10 次/秒限速退避、按来源事件幂等建任务；桥接收到消息不等于建任务。 | 缺抽取边界、限流及重复事件测试。 | AC-F1-2 |
| F2-01、F2-03、EP-F2-07 | 部分：`workflows/[F2] 导入.json` 有带口令判断的 Webhook 节点和 ZIP/普通文件分支，入口未接线且依赖 JSON `kind`/`contentBase64`，不接 F10 的 multipart；缺手动表单和共享入口 Schema。计算层 `compute/src/server/schemas.ts` 与 `docs/contracts/import-parse.schema.json`、`docs/contracts/inventory-summarize.schema.json` 不等于上传入口契约。 | `tests/server/app.test.ts`、`tests/server/contracts.test.ts` 仅验证计算层；缺 Webhook/表单联调。 | AC-F2-1、AC-F2-4、AC-F2-6 |
| F2-02、F2-04、F2-05、F2-06、F2-07、F2-08、F2-10、F2-12 | 解析已有：`compute/src/modules/import/`、`config/file-schemas.json`；前缀、日期、缺失值、去合计/重复行、文本 SKU 和销量窗口有对应逻辑。F2-12 的写入经 X-01/M-04；表上读回未验。 | `tests/import/parse.test.ts`、`tests/import/validation.test.ts`、`tests/import/integration.test.ts`；模拟写表见 `tests/server/app.test.ts`。 | AC-F2-1、AC-F2-3、AC-F2-4 |
| F2-09、F2-11、EP-F2-06 | 部分：`compute/src/modules/import/identity.ts` 有哈希及导出日期比较函数；`compute/src/server/app.ts` 的普通导入记录哈希并按键 upsert，但写前未比较已写行的导出日期，库存 ZIP 分支未接内容哈希去重。 | `tests/import/parse.test.ts`、`tests/import/properties.test.ts` 只证明哈希/比较器性质，缺重放、乱序最终表状态和并发写测试。 | AC-F2-3 |
| F2-13、F2-15、F2-16、EP-F2-05 | `compute/src/modules/inventory/parse.ts`、`xlsx-stream.ts`、`zip.ts` 有流式逐片、汇总及结构错误/字段缺失区分；修复 Windows 大 XLSX 解压流结束挂起并登记 `docs/bugs.md` BUG-001。 | `tests/inventory/inventory.test.ts` 新增大于单块 XLSX ZIP 分片及连续 ZIP 条目回归；真实四分片 ZIP 通过正式解析器得到 32,048 SKU、8,012 SKC、结构校验通过。此开发机结果不代表服务器峰值内存或 S-1 写表。 | AC-F2-4、AC-F2-5、AC-F2-6 |
| F2-14、F2-17、EP-F2-09 | 部分：`compute/src/server/app.ts` 库存分支先备份、写两表新行、切当前编号、删旧行；`compute/src/core/feishu/snapshot.ts` 有轮转。补货和通用读接口未按当前编号过滤；导入未复用 F3 回填档位、标记、建议量和关注 SKU 第三类原因，普通导入覆盖前未备份。 | `tests/server/app.test.ts` 仅模拟写序及写失败时指针不变；`tests/inventory/inventory.test.ts` 验前两类关注原因；缺 INV-05 的故障注入、所有读方一致性及真实表回读。 | AC-F2-4、AC-F2-5 |
| F2-18 | 缺失：库存导入未自动补写 T-01 中的新 SKC。 | 缺新 SKC 补齐和重复导入用例。 | AC-F2-4 相关 |
| F2-19、F2-20 | 部分：`compute/src/server/app.ts` 记录正常/部分失败及普通导入重复；F2 导出有结果消息和日志节点，但入口断开，鉴权/上游失败和真实单聊链路未覆盖。 | `tests/server/app.test.ts` 模拟导入记账；缺 n8n 通知、失败分支及 T-08 对账。 | AC-F2-1、AC-F2-3、AC-F2-5 |
| F2-21、F2-22、F2-23 | 缺失：未见看板/「今日补货」视图配置和真实小样本试导记录；建表定义不是看板，最新日期解析也不是手机展示。 | 缺 V3/V12 相关看板、日期和窗口实测。 | AC-F2-2 |
| EP-F2-01、EP-F2-02、EP-F2-03、EP-F2-04、EP-F2-08 | 部分：解析下沉至 X-01/X-02；`config/file-schemas.json`、解析模块及 M-04 有配置/分批基础，`compute/src/server/schemas.ts` 仍有固定类型映射，表字段仍有代码字面值；批上限未以 V3 校准。 | `tests/core/config.test.ts`、`tests/import/integration.test.ts`、`tests/inventory/inventory.integration.test.ts` 及上述正反例；缺新文件类型只改登记点的验证和真实副本表完整对账。 | AC-F2-1、AC-F2-4、AC-F2-6 |
| F3-01、F3-03、F3-04 | 部分：`workflows/[F3] 补货提醒.json` 有每日 07:00、日期/过期文案及 X-03 节点，触发未接线；最新成功快照过滤、晚到不补发及过期不建任务没有流程保障。 | `tests/restock/calculate.test.ts`、`tests/restock/properties.test.ts` 覆盖纯计算过期；缺定时流程、快照切换及手机结果。 | AC-F3-3、AC-F3-5 |
| F3-02、F3-05、F3-06、F3-07、F3-08、F3-09、F3-10、F3-11、F3-12、F3-13、F3-17、EP-F3-01、EP-F3-02 | 有计算实现：`compute/src/modules/restock/` (`calculate.ts`、`evaluate.ts`、`band.ts`、`trigger.ts`、`suggest.ts`、`marks.ts`)；X-03 读 T-01/T-02/T-11，不用 T-06。`compute/src/modules/restock/README.md` 记录安全库存、风险和数量口径；「数据不全」返回清单还未接消息。 | `tests/restock/calculate.test.ts`、`tests/restock/rules.test.ts`、`tests/restock/properties.test.ts`、`tests/server/app.test.ts`；测试不代表实际推送。 | AC-F3-1、AC-F3-2、AC-F3-3 |
| F3-14、F3-15、F3-16、EP-F3-04、EP-F3-05 | 阻塞：F3 导出读取 `suggestedQuantity` 而 X-03 返回 `suggestedQty`；消息未完整接商品名/标记/全量链接和群目标。任务准备节点不可达，M-05 无查后更新分支，无跨运行按日/SKC 去重。 | `tests/restock/calculate.test.ts` 和 `tests/restock/properties.test.ts` 只测单次条目排序、截断与去重；缺重复调度、跨日续用任务、手机字段用例结果。 | AC-F3-4、AC-F3-5 |
| F3-18、EP-F3-07 | 部分：X-03 使用统一纯计算；`compute/src/modules/restock/README.md` 说明旧版固定基线来源、比较范围及差异。 | `tests/restock/calculate.test.ts` 有固定的 10 SKC 对照用例（不是本轮重跑旧项目）；缺真实批次同输入全量对照及人工抽查 5 个 SKC 的记录。 | AC-F3-6 |
| F3-19、F3-20、EP-F3-03、EP-F3-08 | 部分：`config/params.default.json`、`compute/src/modules/restock/params.ts`、`compute/src/server/app.ts`（读取 T-11）、`docs/contracts/restock-calc.schema.json`；工作流的条数及截止时间仍写在脚本里，日更派生列/参数版本未闭环。 | `tests/core/config.test.ts`、`tests/restock/calculate.test.ts`、`tests/server/contracts.test.ts`；缺修改 T-11 后下一次运行、回写和手机结果的联测。 | AC-F3-1、AC-F3-4、AC-F3-5 |
| EP-F3-06 | 未执行：目标 8,012 SKC 的一次完整计算 ≤ 10 秒。旧矩阵的 9.1 ms 未见可核验的执行记录，不计作本轮结果。 | `tests/restock/real-data.test.ts` 缺本地样例会跳过，只计纯函数耗时而非查表、导入或通知；断言亦未固定恰好 8,012 项。 | AC-F3-6 相关；不替代 AC-F2-6 |
| F4-01、F4-02、EP-F4-01、EP-F4-02、EP-F4-03 | 部分：`workflows/[子] 写日志.json` 经 M-04 追加 T-07；`tools/check-architecture.mjs` 仅查部分工作流有 M-06 标记，不能遍历失败支路；缺专用日志入口 Schema、执行 ID 幂等与全分支接线。 | `tests/server/app.test.ts` 仅模拟通用追加；缺失败路径逐次对账及 10 次抽样日志记录。 | AC-F4-1、AC-F4-3 |
| F4-03、F4-05 | 缺失：未见「今天/本周/失败项」视图导出或手机可见证据，未见面向用户的 07:00 心跳使用说明。 | 缺手机视图及漏收心跳演练。 | AC-F4-2 |
| F4-04、F4-06、EP-F4-04 | 部分：`workflows/[F4] 每日汇总.json` 有 07:00、T-07 读取、按角色计数及推送节点，不调用模型；入口断开，失败数只按全局统计，未按角色统计。 | 缺每日计数、北京时间跨日、定时推送和实时对账测试。 | AC-F4-1、AC-F4-2 |
| F5-01、F5-03、EP-F5-02 | 部分：`workflows/[F5] 周报.json` 有周一 07:00、上周区间、一次 M-08 调用节点；触发未接线，提示词内联，未证周次幂等或一次调用。 | `tests/weekly/weekly.property.test.ts` 测自然周边界，不测定时或真实推送。 | AC-F5-1 |
| F5-02、F5-05、EP-F5-01 | 部分：`compute/src/modules/weekly/numbers.ts` 与 X-04 有汇总、环比和缺失类别；服务以日志推算任务数，工作流没有完整消费全部指标和缺失类别。 | `tests/weekly/weekly.test.ts`、`tests/weekly/weekly.property.test.ts`、`tests/server/app.test.ts`（模拟门店汇总）；缺真实报表逐数对账。 | AC-F5-2、AC-F5-3 |
| F5-04、F5-06、EP-F5-03、EP-F5-04 | 缺失/部分：导出有 M-03 推送、M-06 和 T-10 归档节点，但未生成飞书文档链接或固定四段模板；缺逐项对账脚本。 | 验收清单的抽查步骤不是自动脚本，也没有执行记录。 | AC-F5-1、AC-F5-2、AC-F5-3 |
| F6-01、F6-02、F6-03、F6-08、F6-09、F6-10、EP-F6-04 | `bridge/src/lark.ts`、`bridge/src/config.ts`、`tools/setup/set-subscription.mjs`、`deploy/docker-compose.yml`；`deploy/README.md` 记录独立应用及 A/B/C 消息冒烟。U-04 只是旧版参考；尚不能证明真实卡片回调、单应用单客户端或仅配新应用即扩角色。 | `tests/bridge/config.test.ts`；实测缺 V5、AC-F6-5，配置型扩展缺 AC-F7-8。 | AC-F6-5 |
| F6-04、F6-05、F6-06、EP-F6-01、EP-F6-02、EP-F6-03、EP-F6-07 | `bridge/src/events.ts`、`handler.ts`、`state-client.ts`、`forwarder.ts`、`docs/contracts/bridge-event.schema.json` 与 `workflows/[F6] 桥接事件.json`；桥接过滤本人、按事件键落状态、先回再转发。状态故障时放行；缺 n8n 防重及入口全量 Schema 验证。 | `tests/bridge/events.test.ts`、`tests/bridge/handler.test.ts`、`tests/bridge/confirmation.test.ts` 模拟过滤、去重和快速应答；不证明真实 3 秒分布、并发下游效果或容器重启。 | AC-F6-3、AC-F6-5、AC-F6-6 |
| F6-07、EP-F6-06 | 部分：`bridge/src/connection.ts`、`lark.ts`、`health.ts` 有状态/退避、断线告警判定；依赖 SDK 重连与日志推断，`bridge/src/alerts.ts` 的计算服务 `/alert` 路由未实现。 | `tests/bridge/connection.test.ts`、`tests/bridge/health.test.ts`；缺 24 小时及断网恢复录证。 | AC-F6-5 |
| F6-11、F6-12、F6-13、F6-13a、F6-14、F6-15、F6-16、F6-17、EP-F6-05 | 阻塞：`workflows/[子] 请求确认.json`、`workflows/[子] 确认结果.json` 仅有发卡/状态/回执片段，状态写入未用 X-11 CAS；缺持久待确认索引、真实测试动作与幂等、卡片更新、10 分钟扫描/2 小时提醒/24 小时显式过期。桥接即时 `处理中` toast 不是卡片更新或动作执行；14 天平台限制是规格背景。 | `tests/bridge/confirmation.test.ts` 测合法点击回执和事件去重，`tests/core/state.test.ts`、`tests/server/app.test.ts` 测底层 CAS；缺整条状态机、动作计数、断电重启和真实飞书点击结果。 | AC-F6-1、AC-F6-2、AC-F6-3、AC-F6-4、AC-F6-6 |
| F7-01、F7-02、F7-03、F7-04、F7-06、EP-F7-01、EP-F7-02 | 部分：`config/roles.yaml` 有三角色清单；`workflows/[子] F7 角色对话.json` 只按硬编码 A/B/C 提示词组织单次模型回复，入口未接线，不读取配置所引用的模板（模板缺失），未见按期上线验收。 | `tests/core/config.test.ts`、`tests/bridge/config.test.ts` 仅覆盖加载；缺角色对话及只加配置和应用的扩展验证。 | AC-F7-1、AC-F7-8 |
| F7-05 | 不在范围：财务/客服仅候选。 | 不验收。 | — |
| F7-07、F7-08、F7-09、F7-12、F7-14、F7-15、EP-F7-04、EP-F7-05 | 缺失/部分：有查询/动作名单和日志节点，但无实际「选查询→强制校验→读表/任务/文档→回答→动作」链路、查询/动作 Schema 与失败重试、计算接口角色授权、跨角色指引及来源标注；M-07 未接角色动作。 | 缺角色×表×操作自动权限矩阵、未知查询/缺参数、拒绝越权/无结果、回归对账测试。 | AC-F7-1、AC-F7-2、AC-F7-3、AC-F7-4、AC-F7-5 |
| F7-10、F7-11、F7-13、EP-F7-07、EP-F7-08 | 缺失/部分：模型请求区分 system/user，但没有使用版本化配置模板，没有 X-11 六轮历史、5 秒先回或 10 秒测量；缺回归题文件。 | 缺跨重启对话、响应时间、每角色 10 题及重跑结果。 | AC-F7-1、AC-F7-7 |
| F7-16、F7-17、F7-18、F7-19、F7-20、F7-21、EP-F7-03、EP-F7-06 | 部分：`compute/src/modules/usage/` 与 X-05 算费用/额度并记账；`workflows/[子] 模型调用.json` 在调用之后才记账，不能先拦截，无阈值通知闭环；模型回退是 `deepseek-chat`，接口地址及价格未统一外置。假设费用不是实测。 | `tests/usage/usage.test.ts`、`tests/usage/usage.property.test.ts`、`tests/server/app.test.ts` 验计算/模拟记账；缺真实前置限额、失败/并发记账、80/100 元通知及 V6 一周用量。 | AC-F7-6 |
| F8-01、F8-02、F8-03、F8-04、F8-05、F8-06、F8-07、F8-08、F8-09、EP-F8-01、EP-F8-02、EP-F8-03、EP-F8-04 | 缺失：角色配置只有 `docSearch` 占位，未见 M-11、资料现读、摘要/作废过滤、最多三份/约两万字裁剪、出处及无结果链路；无向量库符合范围，不等于实现。 | 缺纯函数测试、知识库样本文档、20 问和 V13 读长文档实测。 | AC-F8-1、AC-F8-2、AC-F8-3、AC-F8-4、AC-F8-5 |
| F9-01、F9-02、F9-03、F9-04、F9-05、EP-F9-01、EP-F9-04 | 部分：`deploy/docker-compose.yml`、`deploy/Dockerfile`、`deploy/entrypoint.sh` 配置两容器、固定镜像、时区、持久卷、重启、绑定和轮转；`deploy/README.md` 有既有环境摘要。本轮 `npm run build` 通过，计算服务在本地临时端口启动后 `/healthz` 返回 200；Compose 语法用临时空 env 文件校验通过，未启动 Docker 容器。 | `tests/server/app.test.ts` 测计算口令与健康接口；F9-05 环境输出和现有容器的绑定快照见 [S-2 记录](spikes/S-2.md)；仍缺干净部署后的访问范围核验、n8n 登录、双容器从零启动与日志验证。 | AC-F9-6 |
| F9-06、F9-07、EP-F9-03 | 阻塞：`workflows/[F9] 失败告警.json` 的错误触发器未接线，未见其他导出的 error workflow 绑定；`workflows/[子] 告警.json` 使用群机器人 Webhook 而非 M-03 用户单聊，桥接 `alerts.ts` 与未实现的 `/alert` 对接。 | `tests/bridge/connection.test.ts` 对模拟告警/恢复判定有用例；缺实际失败、断线、去重与单聊计时。 | AC-F9-1 |
| F9-08、F9-09、F9-10、EP-F9-02 | 部分：`compute/src/modules/watchdog/` 有连续失败、恢复和磁盘纯判断；`deploy/scripts/watchdog.sh` 每轮只探一个地址（默认 n8n），未查计算模块也未接磁盘判断；服务器失联依赖 F4 心跳。 | `tests/watchdog/watchdog.test.ts` 仅验纯逻辑；缺停机、恢复和实际低盘空间告警演练。 | AC-F9-2、AC-F9-4 |
| F9-11、F9-12、F9-15、EP-F9-06 | 部分：`deploy/scripts/backup.sh` 归档持久数据与工作流、校验后改名、保留七份，不显式加入 `.env`；校验失败时会删除未校验的 `.part`，与 F9-12 末句不符；无 SQLite 一致性/脚本安全重跑证据。 | 缺备份内容、失败保留、恢复可用性、重复运行验证。 | AC-F9-3 |
| F9-13、F9-14、F9-16、F9-17、EP-F9-05 | 缺失：未见飞书私有云备份上传/轮转、Windows 可选拉取、每周多维表格导出及完整 bash/PowerShell 恢复手册；部署说明不是恢复演练记录。 | 缺归档下载恢复、工作流比对和耗时记录（V10）。 | AC-F9-3、AC-F9-5 |
| F10-01、F10-02、F10-03、F10-09、F10-11、EP-F10-01 | 部分：`export-script/worker.mjs` 在进程运行时按北京时间 06:00 后上传已有文件；`export-script/lib.mjs` 有日期窗口计算但未接浏览器。旧 Playwright 脚本不在本仓库；缺页面操作/选择器、下载、ZIP 打包、登录/验证码和 Windows 开机任务，不能确认只改旧脚本指定三处。 | `export-script/tests/lib.test.mjs` 有日期边界用例；缺 Windows 真登录、选择器和四类实导（V9）。 | AC-F10-1、AC-F10-3 |
| F10-04、F10-05、F10-06、F10-07、F10-08、EP-F10-02、EP-F10-03、EP-F10-04、EP-F10-06 | 部分/阻塞：`export-script/index.mjs`、`export-script/lib.mjs` 新框架从环境取配置，有 multipart、可选状态 POST、JSON 日志及退避，不调用旧轮询接口；F2 仍期望 JSON `kind`/`contentBase64` 且入口断开。缺共享契约/状态接收端、超时及与旧脚本的改造对照。 | `export-script/tests/lib.test.mjs` 用替身覆盖配置、multipart 头和重试耗尽，不验 F2 接收、状态上报或旧协议完整迁移。 | AC-F10-1、AC-F10-2 |
| F10-10、F10-12、F10-13、EP-F10-05 | 缺失/阻塞：未见 24 小时无导出监控、按缺失日期自动补导和手动表单；新框架带内容哈希头，F3 有纯过期判断，F2 有普通文件哈希记录，但未闭环处理补传和乱序写入。 | 缺登录过期、关机三天后补跑、重叠日期及手动退路实测。 | AC-F10-2、AC-F10-3 |

## AC 执行状态（§6）

以下为执行门槛，不是通过清单；「阻塞」各项也没有验收结果。步骤和留证方法见 [E-27 验收清单](../tests/acceptance/README.md)。

| AC 编号 | 状态 | 待取得的证据 / 已知阻塞 |
|---|---|---|
| AC-F1-1、AC-F1-4 | 未执行 | 手机上固定清单三步建任务、完成前后两视图；无手机记录。 |
| AC-F1-2、AC-F1-3 | 阻塞 / 未执行（分别） | 秘书抽取→任务子流程未接；独立的真实飞书到期前提醒尚未测。 |
| AC-F2-1、AC-F2-3、AC-F2-4、AC-F2-5、AC-F2-6 | 阻塞 | 导入入口断开/无手动表单；须取副本表的源行数、重复导入日志、SKC 数和 SKU 文本回读、旧快照/告警，以及 4 分片 32,048 行完整导入耗时与计算峰值内存；解析测试不能替代。 |
| AC-F2-2 | 阻塞 | 看板未见；须手机核对按日趋势、利润、排行窗口和数据日期。 |
| AC-F3-1、AC-F3-2 | 未执行 | 有纯规则用例；尚无按 AC 留存的固定样例结果。 |
| AC-F3-3、AC-F3-4、AC-F3-5 | 阻塞 | 缺可运行调度、过期禁止建任务、跨运行提醒/任务去重与正确消息字段；需手机消息和任务列表证据。 |
| AC-F3-6 | 未执行 | 有固定旧版基线用例；未留真实批次同输入逐 SKC 对照与差异记录。 |
| AC-F4-1、AC-F4-2、AC-F4-3 | 阻塞 | 日志失败分支/幂等和手机视图不足；缺逐执行核对及独立随机 10 次抽样记录。 |
| AC-F5-1、AC-F5-2、AC-F5-3 | 阻塞 | 缺可运行定时、完整模板/文档及数字/缺失类别链路；需手机、文档、归档和源表逐数证据。 |
| AC-F6-1、AC-F6-2、AC-F6-3、AC-F6-4、AC-F6-6 | 阻塞 | 缺 CAS 确认动作、过期扫描及卡片更新；需用副本标记验证确认只执行一次、驳回/过期零次及容器重启/事件重投。 |
| AC-F6-5 | 未执行 | A/B/C 消息冒烟不等于 24 小时持续运行；需断网 1 分钟后重连、序列无漏、时序数据。 |
| AC-F7-1、AC-F7-2、AC-F7-3、AC-F7-4、AC-F7-5、AC-F7-6、AC-F7-7、AC-F7-8 | 阻塞 | 缺真实角色查表/任务/授权、无数据答复、模型调用前额度拦截、30 道角色回归题和配置扩展链路；不得以角色配置或纯计费测试记通过。 |
| AC-F8-1、AC-F8-2、AC-F8-3、AC-F8-4、AC-F8-5 | 阻塞 | 缺检索实现、知识库资料与 20 问，不能核验出处、即时生效、作废过滤和无结果。 |
| AC-F9-1、AC-F9-4、AC-F9-5 | 阻塞 | 缺完整失败单聊、实盘阈值告警、云备份；须取手机时间戳、磁盘读数和下载恢复证据。 |
| AC-F9-2、AC-F9-3、AC-F9-6 | 未执行 | 只见既有部署摘要和脚本；缺关 Windows 再停 n8n 的 10 分钟告警/恢复、一次性环境删除重建、干净主机 Compose 复跑记录。 |
| AC-F10-1、AC-F10-2、AC-F10-3 | 阻塞 | 上传框架已在仓库，但缺浏览器导出、兼容的 F2 入口及监控；未执行四类文件带自动来源、登录过期 24 小时、关机三天补跑且无重复。 |

## 公共能力、接口与数据（§4、§5）

| 编号 | 实现、已有测试与缺口 | 关联验证 |
|---|---|---|
| M-01 | `compute/src/core/config.ts` 加载文件/环境，`compute/src/modules/restock/params.ts` 映射表行；`tests/core/config.test.ts`、`tests/restock/calculate.test.ts`。T-11 在 X-03 直接读取，未见所有调用的统一配置快照。 | INV-17、AC-F3-4 |
| M-02、X-06 | `compute/src/core/feishu/token.ts`、`compute/src/server/app.ts`、`docs/contracts/feishu-token.schema.json`；`tests/server/app.test.ts` 仅模拟令牌返回及应用参数校验，缺真实刷新/缓存接入证据。 | G-05 |
| M-03 | `workflows/[子] 发消息.json` 取 X-06 令牌并发送；缺完整卡片更新分支和端到端测试。 | AC-F3-5、AC-F5-1、AC-F6-1 |
| M-04、X-07 | `compute/src/core/feishu/bitable.ts`、`compute/src/core/feishu/snapshot.ts`、`docs/contracts/bitable.schema.json`；`tests/server/app.test.ts` 有假客户端读/追加与 upsert 校验。库存替换在 X-02；缺通用写前快照、角色校验和 V3 真实批量限制。 | AC-F2-3、AC-F2-5、V3 |
| M-05 | `workflows/[子] 任务.json`；缺固定清单分页、更新/幂等及独立工作流测试（见 F1）。 | AC-F1-2、AC-F3-4、AC-F7-3 |
| M-06 | `workflows/[子] 写日志.json` → `/bitable/append`；静态标记和通用追加模拟，不证明每次执行/失败均写且不重写。 | INV-15、AC-F4-1、AC-F4-3 |
| M-07 | `workflows/[子] 请求确认.json` 和 `workflows/[子] 确认结果.json`；桥接回执和 X-11 单键 CAS 可测，卡片生命周期与动作未闭环。 | INV-12、AC-F6-1 至 AC-F6-4、AC-F6-6 |
| M-08 | `workflows/[子] 模型调用.json`；先调用后计费，缺调用前限额、配置化价格/地址、统一异常处理及工作流测试。 | AC-F7-6、V6 |
| M-09 | `workflows/[子] 告警.json` 有状态/恢复设计，绕过 M-03；`bridge/src/alerts.ts` 的 `/alert` 无服务端实现。模拟连接测试不能验收两条告警链路。 | AC-F9-1、AC-F9-2 |
| M-10、X-05 | `compute/src/modules/usage/`、`compute/src/server/app.ts`、`docs/contracts/usage-record.schema.json`；用量单测、属性测试和模拟 T-09 追加存在，真实调用与表/状态的一致性未证。 | INV-11、AC-F7-6、V6 |
| M-11 | 缺文档读取子流程/模块及测试。 | AC-F8-1 至 AC-F8-5、V13 |
| M-12、X-01 | `compute/src/modules/import/`、`compute/src/server/app.ts`、`docs/contracts/import-parse.schema.json`；`tests/import/` 有解析与校验，`tests/server/app.test.ts` 模拟写入；导出日期保护未接。 | AC-F2-1、AC-F2-3 |
| X-02 | `compute/src/modules/inventory/`、`compute/src/server/app.ts`、`docs/contracts/inventory-summarize.schema.json`；库存测试和快照模拟；缺完整批量实测及读方隔离（F2-14）。 | AC-F2-4、AC-F2-5、AC-F2-6 |
| X-03、X-04 | `compute/src/server/app.ts` → `compute/src/modules/restock/`、`compute/src/modules/weekly/`；`docs/contracts/restock-calc.schema.json`、`docs/contracts/weekly-numbers.schema.json`；`tests/server/app.test.ts` 仅模拟两接口及部分数据口径。 | AC-F3-1 至 AC-F3-6、AC-F5-1 至 AC-F5-3 |
| X-08、X-09 | `compute/src/server/app.ts` 的 `/healthz` 和 `tests/server/app.test.ts`；`compute/src/server/schemas.ts`、`docs/contracts/README.md`、`tests/server/contracts.test.ts` 主要核对必填字段，尚非逐入口全请求/响应及兼容性门禁，健康路由无对应 Schema。 | E-11、F9-08 |
| X-10、X-11 | `deploy/docker-compose.yml`、`deploy/scripts/backup.sh` 包含计算卷；`compute/src/core/state/store.ts`、`compute/src/server/app.ts`、`docs/contracts/state.schema.json` 有 TTL、CRUD、单键 CAS；`tests/core/state.test.ts`、`tests/server/app.test.ts` 测同目录重开/CAS，不是容器重启或备份恢复。待确认枚举及对话历史消费缺失。 | AC-F6-6、AC-F9-3 |
| T-01、T-02、T-03 | `tools/setup/bitable-tables.json` 和 `tools/setup/create-bitable-tables.mjs` 声明/创建表（不作线上存在证明）。X-02/X-03 有模拟 T-02/T-03 相关写入，缺 T-01 新 SKC、当前快照读隔离、派生列/关注原因和文本往返。 | AC-F2-4、AC-F2-5、AC-F3-5 |
| T-04、T-05、T-06 | 同上建表定义；`config/file-schemas.json` + X-01 映射唯一键，`tests/import/parse.test.ts` 及模拟 HTTP 测试；缺旧导出保护、销量快照 90 天清理和手机看板。 | AC-F2-1、AC-F2-2、AC-F2-3 |
| T-07、T-08、T-09 | 建表定义、M-06/X-01/X-02/X-05；`tests/server/app.test.ts` 模拟追加。缺真实表覆盖、每次执行与每次模型调用逐笔对账。 | AC-F4-1、AC-F2-3、AC-F7-6、V6 |
| T-10、T-11 | 建表定义、F5 归档节点与 X-03 参数读取；`tests/restock/calculate.test.ts` 测参数映射。缺周报文档链接归档及手机改参数后复跑证据。 | AC-F5-1、INV-17 |
| T-12 | 容量及批量限制未核实；M-04 当前默认分批值不是实测。 | V3、S-1 |
| A.1、A.2、A.3 | 店铺日汇总、平台利润和销量统计的格式由 `config/file-schemas.json`、`compute/src/modules/import/` 承接；`tests/import/parse.test.ts`、`tests/import/integration.test.ts`。 | AC-F2-1、AC-F2-2；历史样例不替代副本表对账。 |
| A.4、A.5、A.6 | 库存分片和汇总口径见 `compute/src/modules/inventory/` 及对应单测/属性测试；A.6 的单个 SKU 差异是已知样例，不是完成口径调查。 | AC-F2-4、AC-F2-6、V11、V16 |

## 系统不变量（§1.6）

| 编号 | 当前测试与边界 | 未满足的属性 / 关联 AC |
|---|---|---|
| INV-01 | `tests/import/parse.test.ts` 测哈希稳定；`tests/import/properties.test.ts` 不测重放。 | 缺同一文件任意次导入后各业务表不变、含库存的属性测试；AC-F2-3 阻塞。 |
| INV-02 | `tests/import/properties.test.ts` 测 `shouldOverwrite` 自反/传递；服务未调用该比较器保护已写行。 | 缺乱序到达的最终表属性测试；AC-F2-3 相关。 |
| INV-03 | `tests/import/parse.test.ts`、`tests/inventory/inventory.test.ts`、`tests/core/numbers.test.ts` 测解析文本。 | 缺任意文本 SKU 经真实表写入/读出逐字相同的属性及联测；AC-F2-4 阻塞。 |
| INV-04 | `tests/inventory/inventory.property.test.ts` 覆盖 SKC 去重数、库存/7 天销量守恒。 | 已有纯计算属性；AC-F2-4 的真实表计数仍阻塞。 |
| INV-05 | `tests/server/app.test.ts` 有写入顺序和单一失败点的模拟测试。 | 缺多故障点/并发读属性，所有读方未按当前编号过滤；AC-F2-5 阻塞。 |
| INV-06、INV-07、INV-09 | `tests/restock/properties.test.ts` 测非负整数或留空、库存单调、过期无条目。 | 已有纯计算属性；手机文案、任务隔离仍需 AC-F3-1 至 AC-F3-3。 |
| INV-08 | 同一清单内去重有属性用例；无跨执行的通知/任务幂等。 | 缺任意次重复运行和跨日未完成任务的属性测试；AC-F3-4 阻塞。 |
| INV-10 | `tests/restock/calculate.test.ts` 有固定缺字段例；`tests/inventory/inventory.test.ts` 测缺失标记。 | 缺任意必需字段缺失的属性测试及消息清单联测。 |
| INV-11 | `tests/usage/usage.property.test.ts` 测纯月累计/对话上限；`tests/usage/usage.test.ts` 有跨日月及周报/告警豁免。 | 未证真实 T-09 与累计一致，也未在模型调用前拦截；AC-F7-6 阻塞。 |
| INV-12 | `tests/core/state.test.ts` 测 CAS 单胜者、`tests/bridge/confirmation.test.ts` 测回执/去重。 | 缺卡片完整状态机（并发、驳回、过期、重启、动作计数）的属性；AC-F6-1 至 AC-F6-4、AC-F6-6 阻塞。 |
| INV-13 | `tests/bridge/handler.test.ts`、`tests/bridge/confirmation.test.ts` 有固定重复事件及重建 handler 用例。 | 缺任意重投次数、并发与状态失效时的最终副作用属性；放行时下游无去重；AC-F6-6 阻塞。 |
| INV-14 | `config/roles.yaml` 是配置，非强制授权；未见角色×表×操作矩阵。 | 缺允许清单、接口鉴权及自动权限矩阵/属性测试；AC-F7-1、AC-F7-4、AC-F7-8 阻塞。 |
| INV-15 | `tools/check-architecture.mjs` 只查流程中有标记；T-07 为追加，无执行幂等保证。 | 缺成功/失败/重试分支每次恰一条的属性与实测；AC-F4-1、AC-F4-3 阻塞。 |
| INV-16 | `tests/weekly/weekly.property.test.ts` 测自然周；`tests/weekly/weekly.test.ts` 测计算/缺失。 | 部分属性已有；缺最终文档数字、缺数据文案与源表输出一致的属性/联测；AC-F5-2、AC-F5-3 阻塞。 |
| INV-17 | `tests/restock/calculate.test.ts`、`tests/restock/rules.test.ts` 测参数映射/变化；架构检查未全面识别阈值。 | 缺改 T-11 后下一次运行和回写的属性与运行证据；仍有工作流写死参数。 |

## 工程原则、完成定义与强制机制（§0、§1）

| 编号 | 对应实现 / 校验 | 当前缺口或验收证据 |
|---|---|---|
| §0.3–§0.6 | 工作方式、红线、汇报及骨架；实现/门禁证据见本节 E、DoD、Z，阶段证据见 P-1/P0 和期报。 | `docs/decisions.md` 有选型记录；缺完整 P-1 放行、独立评审及期报，不以骨架或本矩阵代替。 |
| E-01、E-02、E-03、E-08、E-09 | `workflows/`、`compute/`、`bridge/`、`config/`；`tools/check-architecture.mjs` 检查目录、流程名、节点数和内联代码行数。 | 静态检查非完整分层/单职责评审，不验证流程是否可达。业务计算见 F2/F3/F5/F7。 |
| E-04、E-05、E-06 | §4 能力映射、附录 B、`compute/src/core/feishu/bitable.ts`；`tests/server/app.test.ts` 验模拟统一访问。 | 缺各任务复用核对记录；表字段仍写在服务/工作流，部分告警和卡片绕开 M-03。 |
| E-07、E-13、E-14、E-15、E-16 | `config/`、`compute/src/core/config.ts`、导入模块、`compute/src/modules/restock/marks.ts`、M-08；配置、解析和规则有单测。 | 配置扩展链路缺失，阈值/字段/地址仍有硬编码；缺 AC-F7-8 和新类型/规则不改骨架的验证。 |
| E-10 | 本地 Git、导出目录与 `.gitignore`。 | 工作树部分导出尚未纳入提交，未见阶段标签与期报对应证据。 |
| E-11、E-12、E-25 | `docs/contracts/`、`compute/src/server/schemas.ts`、`bridge/src/events.ts`、模块 README、`package-lock.json`；`tests/server/contracts.test.ts`、`tests/bridge/events.test.ts`。 | 缺上传/模型动作查询/专用日志等入口契约、完整响应/兼容性校验，部分运行说明未跟上导出；不能据依赖锁定判整个安全编码通过。 |
| E-17、E-18、E-19、E-20、E-21 | M-02/M-04、流式库存模块、桥接应答及退避；库存回归用例与本机真实 ZIP 解析已有记录。 | 缺 V3 限额、目标服务器峰值内存测量、任务限速、缓存实测及真实 3/5/10 秒响应证据。 |
| E-22、E-23、E-24 | `compute/src/core/errors.ts`、`logger.ts`、状态库、`bridge/src/forwarder.ts`、Compose 日志配置；`tests/core/errors.test.ts`、`tests/core/logger.test.ts`、`tests/core/state.test.ts`、`tests/bridge/handler.test.ts`。 | 外部调用未全接统一处理、未覆盖所有幂等写和脱敏；桥接转发的告警路由、导出框架的完整日志字段与统一失败处理仍缺。 |
| E-26、E-27、E-28 | `tests/` 的逻辑/模拟/条件真实文件用例、`tests/acceptance/README.md`、`regression-cases.md` 和 `verify-traceability.ts`；`package.json` 的 `check` 和 `tsconfig.json`。 | 测试缺口见功能及 INV 表；静态追溯检查不代表 AC 实测。当前 `npm run check` 已通过，不据此宣称未执行的真实环境验收通过。 |
| E-29、E-30 | `deploy/docker-compose.yml`、`deploy/README.md`、副本表重跑清单。 | 缺干净部署/恢复与正式写入前副本表验证、阶段交付记录。 |
| DoD-01、DoD-13、Z-05、Z-16 | 本矩阵编号→实现→测试→AC、INV 表。 | 追溯覆盖不是实现/验收覆盖；没有测试的条款仍未完成。 |
| DoD-02、Z-01、Z-02、Z-03、Z-13 | `package.json`、`tools/check-architecture.mjs`、`tools/check-coverage.mjs`、`.githooks/pre-commit`、`.githooks/pre-push`；D-003。 | 当前轻量档 70%/85%/5%，P2 标准 85%/95%/3% 未切；架构脚本仅查契约目录/文件、部分硬编码与密钥模式，跳过 `compute/src/` 与 `bridge/src/` 的密钥正则扫描，直连接口部分仅告警，不验工作流路径；本轮只读确认 `core.hooksPath=.githooks`，并通过 `git hook run pre-commit` 实际执行成功（`npm run check` 全通过）；尚无真实提交和推送记录，pre-push 仅静态核对。 |
| DoD-03、DoD-04、DoD-05、DoD-06、DoD-07、DoD-08、DoD-09 | 分别对应 E-26/E-27、E-07、E-05、E-11/E-25、E-22/E-23、E-24、E-12。 | 部分有测试与文档；仍有配置、复用、入口、失败处理与日志缺口，见上表。 |
| DoD-10、DoD-11、DoD-12、Z-04 | 副本表清单、性能用例、`docs/reviews/README.md`。 | 缺副本表验证、性能实测及附录 F 要求的独立逐条评审记录；README 是模板，不是评审通过。 |
| DoD-14、Z-07、Z-08 | `docs/debt.md`、`docs/exceptions.md` 已有登记模板。 | 未见已登记条目或独立审查，不能以空表证明无债/无例外。 |
| Z-06、Z-11、Z-12 | `docs/reports/README.md` 列出期报要求。 | 缺逐条原则审计、每周检查记录及含工程合规的正式期报。 |
| Z-09、Z-10 | §0.4、§1.5 及附录 F 是执行规则。 | 未见原文下发留证或违规处理记录；不因无记录推断违规。 |
| Z-14、Z-15、Z-17 | 多处 `fast-check` 用例见 INV 表；`docs/bugs.md` 登记 BUG-001 及对应回归测试。 | 未覆盖所有 INV，属性反例记录仍待补充；形式化证明按规格不在本期范围。 |

## 全局约束、非功能、组件与风险（§2、§3、§7、§8）

| 编号 | 实现 / 验证点与缺口 |
|---|---|
| C-01、C-02、C-03、C-04、K-01、K-02、K-07、K-08 | 角色/应用、手机场景和 11 表定义见 `config/roles.yaml`、`deploy/README.md`、`tools/setup/bitable-tables.json`。应用有既有创建/消息冒烟记录；功能栈未闭环，手机/两群及正式表需 H-02、H-05 与相应 AC。 |
| C-05、C-06、C-10、C-12、K-06 | `deploy/README.md` 有 Linux 环境摘要；配置决策 D-006 记录实际可用内存与规格主机约束不一致，需 H-03 补证。Windows 仅有上传框架，缺浏览器导出与开机任务；不能据旧项目说明推断已迁移；旧项目按只读约束处理（U-09）。 |
| C-07、C-09、K-09、NF-05 | M-08/M-10、`tests/usage/usage.test.ts`；默认模型与调用前护栏未落实，运行成本未实测（V6、R-01）。 |
| C-08、N-01、N-02、N-03、N-04、N-05、N-06、N-07、N-08 | 范围排除项：不做 aily/Dify/社区节点、自建网页账号、博主分析、多人审批、旧角色体系、自建 DB/向量库、库存趋势、真实金额动作和公网开放。文件状态存储、n8n SQLite 和 F7 的角色能力校验不是自建数据库或多人审批。合规需评审，不能因未见实现就标系统通过。 |
| C-11、G-01 | `compute/src/core/time.ts`、`tests/core/time.test.ts`、Compose 与定时导出时区；待实际触发校验。 |
| C-13、G-05 | `config/.env.example`、`.gitignore`、M-02 和部署/凭证约定；桥接也读取应用凭证（长连接），与 G-05「只有计算模块读取」文字不完全一致；静态扫描不能证明线上凭证存放或轮换。 |
| K-03、K-04、K-05、K-10、G-03、G-13、NF-04 | `deploy/docker-compose.yml`、`deploy/Dockerfile`、`deploy/scripts/watchdog.sh`；两容器方案、固定版本、私网/回环、X-08 和口令模拟测试已有，需核查实际暴露面、计划任务、登录及 AC-F9-6。计算服务映射宿主回环供本机检查，不是公网端口。 |
| G-02、G-04 | `bridge/src/events.ts`、`tests/bridge/events.test.ts` 验本人/群过滤；F2/F6 导出有共享口令判断，F2 入口断开，未实测所有 Webhook 拒绝错误口令。 |
| G-06、G-07 | `tools/setup/`、`config/roles.yaml` 和 M-04 的 HTTP 接口；实际权限及协作范围未验（V4），角色后端强制授权缺失；P0 `lark-cli` 看板试跑无记录。 |
| G-08、G-09、G-10、NF-02 | M-06/M-07、库存备份链路；日志覆盖/幂等、确认生命周期、普通覆盖前备份不完整（AC-F4-1、AC-F6-1、AC-F2-5）。 |
| G-11、G-12、G-14 | 周报/库存/补货数字在计算模块；F7 缺强制查表/校验与回答来源、窗口、无数据处理，不能据提示词验收。 |
| NF-01、NF-06、NF-07 | 对应 F6 应答、F7 超时提示、F4 心跳、EP-F2-05/EP-F3-06；仅局部模拟，缺用户手册与真实延迟、内存记录。 |
| NF-03 | 本地备份脚本，缺云端/Windows/每周表格与恢复证据（F9-11 至 F9-17）。 |
| R-01、R-10 | M-08/M-10 和 F7 数据真实性控制；缺调用前护栏、允许清单及实际回答/成本校验。 |
| R-02、R-06、R-13 | M-06、架构检查、DoD 和 P0 骨架；缺日志对账、每期开工前官方接口复核和阶段审计。 |
| R-03、R-12 | 桥接重连/健康、Compose 重启、看门狗及备份；缺长稳、断网与恢复实测。V5 备选未选择，不代表允许变更公网红线。 |
| R-04、R-05、R-09 | F10 手动退路/补跑、F3 快照过期和 F7 数据口径；有过期计算和上传框架用例，缺真实导出、口径对照与手机提示。 |
| R-07、R-08、R-11 | F9 本地备份和 G-10 快照；缺周导出、异地云备份、实盘告警、普通覆盖保护与恢复演练。 |

## P-1 Spike、分期与现场实测（§9–§11）

| 编号 | 可追溯材料 | 当前结论 |
|---|---|---|
| S-1（V3） | [S-1 记录](spikes/S-1.md)：本会话在 `ceo-lite-compute`（Node 22.24.0）中以 `env -i` 无凭据执行 `node /tmp/p1-s1-runner.mjs --dry-run`，解析实际 ZIP `/tmp/p1-s1.zip`（来自 `.tmp/P1-S3/output/库存全量_20261211_043019.zip`）成功：`parts=4 rows=32048 skcs=8012 fields=38`。V16 对该批 13 个完整性字段统计为 0 缺失；正式 ZIP 解析器修复 Windows 大分片挂起后，本机真实 ZIP 复测 32,048 SKU / 8,012 SKC、结构校验通过，详见 S-1 记录和 BUG-001；另用 Windows .NET ZIP/XML API 直接从原始 ZIP 独立核对，确认 32,048 个唯一 SKU、8,012 个唯一 SKC，无空键或重复 SKU 键。另有 `spikes/s1-preflight.mjs` 写入前分页检查同名 Base，6 项 Spike 离线测试覆盖同名项、畸形列表、重复或缺失分页令牌和权限错误；响应形状尚未用真实 API 核实。 | 阻塞 / 未执行：dry-run 计数不是写入实测；未调用飞书 API、未创建 Base 或表、未写记录。真实批量写入、dup/upsert、分页读回、写入及读回耗时、手机端均未验证；备选未选定。历史同名 Base 状态与隔离测试表授权仍待核实；沿用现有不再次建 Base、不重试写入、不访问正式表的边界。 |
| S-2（V5） | [S-2 记录](spikes/S-2.md)：飞书后台已核实 T1、T2 均存在且已启用并发布 1.0.0；两应用事件配置页保存后显示长连接模式，但未看到消息事件条目，T1 版本预览将该配置列为待发布变更，连接验证显示“连接失败”。两应用权限页当前可见权限均为 `im:message.p2p_msg:readonly`，所需事件权限待核验。另有本地 `tools/setup/s2-observer.mjs` / `tests/bridge/s2-observer.test.ts`（9 项离线测试通过）、安全凭据导入器及 8 项合成测试。当前正式 `npm run check` 已通过，41 个测试文件、424 项测试；S-1 的 6 项预检离线测试属于 `spikes/` 临时验证目录，不纳入正式质量门。App SDK `1.57.0` 未导出 `registerApp`，H-01 改为用户在飞书开发者后台手动建应用、CLI 隐藏录入凭据。 | 阻塞 / 未执行：后台配置和离线测试不构成 S-2 实测。两个应用的消息事件、权限和凭据安全导入仍待核验，未运行真实长连接，未做 24 小时观察、1 分钟断网、测试容器重启或 ACK 端到端测量；无恢复及跨应用串扰结论，未确认备选，P-1 状态不变。 |
| S-3（V9） | [S-3 记录](spikes/S-3.md)：2026-12-10/11 在真实 Windows 登录环境运行未经修改的旧脚本，四类文件下载成功；上传重定向到本机无落盘 mock。 | 通过，仅限真实页面选择器与下载兼容性；不证明真实 NAS、飞书写表或下游生效。 |
| S-4（V1/V2/V4/V14/V16） | 应用创建/服务器摘要、任务导出、建表工具与库存校验。V16 已对 2026-12-11 最新库存四分片完成离线统计，32,048 行、8,012 个 SKC，13 个完整性字段均未见缺失；脱敏 JSON 位于 `.tmp/P1-S3/logs/v16-result-2026-12-11.json`。 | 部分材料，不是 S-4 总结论；V14 已完成目标主机只读检查；仍缺审批、任务实操和协作者验证。V16 结论仅适用于该批输入，不解除 S-1 写入与 S-2 长连接阻塞。 |
| P-1 | 要求 S-1/S-2/S-3 有通过或选定备选的记录才开始 P0 业务开发（骨架可并行）。 | 未放行；S-1 仅完成离线解析和源数据独立基线，S-2 尚未开始真实长连接实验，两项均未通过且未选定备选。 |
| P0、P1、P2、P3 | §9 为分期范围，现有文件分布不能反推阶段完成；`docs/reports/README.md` 仅为模板。 | 未见期末报告、独立评审、阶段标签与手机连续 3 天用后记录；不标任何阶段已验收。 |

| 编号 | 可定位的现状 | 未取得的现场证据 / 备选状态 |
|---|---|---|
| V1 | `deploy/README.md` 有 4 个应用的历史部署记录；`tools/setup/create-feishu-app.mjs` 仅本地录入凭据，不能创建或验证应用。 | 部分记录：应用须在飞书开发者后台手动创建，未见本租户是否需要管理员审批的专项结果；规格无备选。 |
| V2 | M-05 导出片段。 | 阻塞：缺真实创建、提醒、完成、查询、原生优先级记录；未定是否仅保留创建/查询。 |
| V3 | M-04 分页/分批；[S-1 记录](spikes/S-1.md)中的 dry-run 仅取得原 ZIP 解析计数；新增的 S-1 写入 runner 会先完整分页检查同名 Base，检查异常或发现同名项时终止。 | 阻塞 / 未执行：无真实写入行数、容量或批量限制证据；批量写入、dup/upsert、分页读回、写入及读回耗时、手机端均未验证。未选择仅保留需关注 SKC 的备选。历史同名 Base 状态与隔离测试表授权仍待核实；目前不再次建 Base、不重试写入，也不访问正式表。 |
| V4 | `tools/setup/bitable-tables.json` 与建表脚本。 | 未执行四应用加入表格/文档/知识库协作者验证；OAuth 备选未定。 |
| V5 | S-2 冒烟及 `tests/bridge/` 模拟用例。 | 未执行 24 小时/断网/恢复与真实 3 秒验证；无备选采用决定。 |
| V6 | 模型预算假设、用量模块及测试。 | 阻塞：缺一周真实 T-09 用量、费用和与估算的对照；未据实调整历史/资料/限额。 |
| V7 | `spikes/v16-audit.mjs` 统计脚本；正式 `parseInventoryZip` 对 2026-12-11 四分片真实 ZIP 的本机复测。 | 本机完整解析 32,048 SKU、8,012 SKC，结构校验通过，耗时约 7.4 秒；该时间不是目标服务器测量。仍未测目标服务器峰值内存，V7 尚未完整验收。 |
| V8 | F2 仅有断开的 Webhook，协议不兼容 F10 的 multipart，缺手动表单。 | 阻塞：缺真实 ZIP 在两入口的上传限额；无分片/共享目录备选决定。 |
| V9 | [S-3 记录](spikes/S-3.md)：真实 Windows 登录环境中未经修改的旧脚本下载四类文件。 | 选择器与下载验证通过，无需备选；上传重定向到本机 mock，不是 F10 生产端到端验收。 |
| V10 | `deploy/scripts/backup.sh` 仅本地归档。 | 未执行完整飞书云上传/限制试验、下载恢复与可选 Windows SSH 拉取；无降级方案决定。 |
| V11 | 最终需求附录 A.6 有单个 SKU 口径差异，F3 走库存表。 | 未执行一周同窗口对照及原因核实；单一案例不是结论或用户确认。 |
| V12 | 需求有日期差 2 天的样例事实，解析器能取表中日期。 | 阻塞：缺看板显示数据自身最新日期的现场核对；无备选。 |
| V13 | M-11 缺失。 | 未执行真实 10 份文档、频率与长文支持测试；未启用每日缓存备选。 |
| V14 | [H-03 / V14 只读复核](spikes/S-2.md)记录了目标主机的系统版本、Docker 和 Compose 版本、内存与磁盘。 | 已验证 Docker 29.1.3、Compose v2.40.3，无需安装备选；不计干净部署验收。 |
| V15 | 最终需求附录 C 记录 14 天卡片限制；实现未闭环 24 小时过期。 | 未执行真实老卡更新或过期的验证；规格无备选。 |
| V16 | `spikes/v16-audit.mjs` 按配置读取 13 个 `dataCompletenessFields`，对 2026-12-11 最新库存四分片流式统计；摘要和文件哈希见 `.tmp/P1-S3/logs/v16-result-2026-12-11.json`。 | 已执行该批输入统计：32,048 行中不完整 0 行（0%）；8,012 个 SKC 中不完整 0 个（0%）；13 个字段逐项均为 0 缺失。该批无需采用新品豁免，不推及其他批次。 |

| 编号 | 人工前置 / 参考 | 当前状态 |
|---|---|---|
| H-01、H-02 | `deploy/README.md`、D-007 说明手动创建/审批和本地录入；还需模型凭证、两群与机器人。 | 部分记录；本地工具不证明测试应用已创建、审批通过或凭据有效；未核实群/告警实操，不留存凭据。 |
| H-03、H-04、H-05 | 服务器环境检查、Windows 店小秘登录、阶段手机试用 3 天及资料/可选商品配置。 | H-03 已通过 SSH 只读代采 F9-05 环境输出，见 [S-2 记录](spikes/S-2.md)；主机可见内存 3.3 GiB，低于 C-05 规格。H-04 的实际登录导出见 S-3；H-05 未见完成证据。 |
| U-01、U-02、U-03、U-04 | 旧版补货、导入校验、Windows 导出及长连接为只读参考。 | F3 有固定旧版基线；F2 局部规则可比；无旧导出/旧卡片独立验收证据。 |
| U-05、U-06、U-07、U-08、U-09 | 旧告警/备份做法、真实历史文件路径及明确排除/禁止项。 | 参考资料不是当前实现证据；真实文件用例见 F2/F3；不打开旧项目密钥文件、不搬不在范围的系统。 |
