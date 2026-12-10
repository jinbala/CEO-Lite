# 导入解析与校验（F2-04 ~ F2-12、EP-F2-02/03/08）

## 文件

| 文件 | 职责 |
|---|---|
| `identity.ts` | 文件名识别、导出日期、sha256 内容哈希、`shouldOverwrite` |
| `cells.ts` | 第一行表头按 `spec.columns` 绑定列号，单元格按 `type` 转换 |
| `sheet-window.ts` | 从销量统计工作表名解析窗口起止日期 |
| `parse.ts` | `parseWorkbook` / `parseImportFile`，逐行校验与去重 |
| `index.ts` | 对外导出 |

列名、必填字段、跳过行规则、唯一键全部来自 `config/file-schemas.json`；
模块内没有列名常量。

## 校验规则

- 日期必须 `YYYY-MM-DD`（F2-04），晚于 `today` 的行拒收（F2-06）。
- `--`、空字符串按缺失处理，数值/整数转成 `null`（F2-05）。
- `skipRowWhen` 命中的行（平台利润“合计”）静默跳过（F2-07）。
- 带 `dateField` 的表按 `uniqueKey` 去重，保留最后一行（F2-08）。
- `SKU ID` 按文本读取，前导零与长 ID 不经过数值转换（F2-10）。
- 缺列、无数据行、日期格式全错、销量窗口读不出 → `ok=false`；
  单行日期错误/未来日期/缺必填值只记 issue 并跳过该行，其他行仍返回。
- 每个 issue 使用 `core/issue-codes.ts` 的 code，带 Excel 行号和字段名。

## 销量统计窗口

工作表名形如 `xiaoliangtongji_2026-12-03-2026-12-09`。真实导出受 Excel
31 字符工作表名限制，结束日期会被截断（如 `..._2026-12-03-2026`）；
此时按 F2-12 的“每份 7 天合计”由起始日推算结束日，再用截断后的年/月/日
校验，校验不过才报 `window_not_found`。

## 测试

- `tests/import/parse.test.ts`：用 exceljs 在内存生成 XLSX 覆盖各条规则。
- `tests/import/properties.test.ts`：fast-check 覆盖覆盖判定与导出日期往返。
- `tests/import/integration.test.ts`：读取 `D:\店小秘导出\` 最新真实文件；
  目录不存在时整组跳过，不影响 CI。
