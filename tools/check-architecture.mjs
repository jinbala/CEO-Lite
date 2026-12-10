#!/usr/bin/env node
/**
 * 架构检查（Z-01）：把第 1 节的原则变成能失败的检查。
 * 用法：node tools/check-architecture.mjs
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const failures = [];
const warnings = [];

function fail(message) {
  failures.push(message);
}

function walk(directory, predicate = () => true) {
  if (!existsSync(directory)) return [];
  const out = [];
  for (const entry of readdirSync(directory)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'coverage' || entry === '.git')
      continue;
    const full = path.join(directory, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) out.push(...walk(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out;
}

const relative = (file) => path.relative(root, file).split(path.sep).join('/');

// (h) 目录结构符合 E-09
const requiredDirs = [
  'docs',
  'workflows',
  'bridge',
  'compute',
  'deploy',
  'tests',
  'config',
  'export-script',
];
for (const dir of requiredDirs) {
  if (!existsSync(path.join(root, dir))) fail(`缺少目录 ${dir}/（E-09）`);
}

// (a)(b)(c)(d)(e) n8n 导出 JSON
const workflowFiles = walk(path.join(root, 'workflows'), (file) => file.endsWith('.json'));
for (const file of workflowFiles) {
  const name = relative(file);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${name} 不是合法 JSON：${error.message}`);
    continue;
  }
  const nodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
  if (nodes.length > 30) fail(`${name} 节点数 ${nodes.length} 超过 30（E-03）`);
  const workflowName = parsed.name ?? '';
  const isSub = workflowName.startsWith('[子]');
  const isTest = /测试/.test(workflowName);
  if (!isSub && !isTest && !/^\[F\d+\]/.test(workflowName)) {
    fail(`${name} 工作流名称 "${workflowName}" 不符合 E-08`);
  }
  for (const node of nodes) {
    const code =
      typeof node.parameters?.jsCode === 'string'
        ? node.parameters.jsCode
        : node.parameters?.functionCode;
    if (typeof code === 'string' && code.trim().split('\n').length > 30) {
      fail(`${name} 节点 "${node.name}" 内联脚本超过 30 行（E-02）`);
    }
    const url = typeof node.parameters?.url === 'string' ? node.parameters.url : '';
    if (
      /open\.feishu\.cn|open\.larksuite\.com/.test(url) &&
      !/\/auth\/v3\/tenant_access_token/.test(url)
    ) {
      const isPublic = node.parameters?.options?.response?.response?.neverError ?? false;
      const allowed =
        isPublic ||
        nodes.some((candidate) =>
          /\[子\].*(消息|任务|表格|日志|确认)/.test(String(candidate.name ?? '')),
        );
      if (!allowed) {
        warnings.push(`${name} 节点 "${node.name}" 直接调飞书接口，确认是否应走 M-03/M-04/M-05`);
      }
    }
  }
  if (!isSub && !isTest) {
    const callsLog = nodes.some(
      (node) =>
        /\[子\].*日志/.test(String(node.name ?? '')) ||
        /M-06/.test(String(node.notes ?? '')) ||
        /writeLog/.test(JSON.stringify(node.parameters ?? {})),
    );
    if (!callsLog) fail(`${name} 没有调用写日志子流程 M-06（F4-02）`);
  }
}

// (f) 硬编码 ID / 阈值 / 模型名
const sourceFiles = [
  ...walk(path.join(root, 'compute'), (file) => file.endsWith('.ts')),
  ...walk(path.join(root, 'bridge'), (file) => file.endsWith('.ts')),
];
const modelNamePattern = /['"]deepseek-[a-z0-9-]+['"]/i;
const longIdPattern = /['"](\d{16,})['"]/g;
for (const file of sourceFiles) {
  const name = relative(file);
  const text = readFileSync(file, 'utf8');
  if (modelNamePattern.test(text)) fail(`${name} 硬编码了模型名（E-16）`);
  const idMatches = text.matchAll(longIdPattern);
  for (const match of idMatches) {
    fail(`${name} 硬编码了长数字 ID ${match[1]}（Z-01.f）`);
  }
}

// (k) CommonJS 包只能用默认导入：具名导入在 Node 运行时才报错，本地 vitest 会掩盖
const CJS_PACKAGES = ['exceljs', 'yauzl', 'yaml'];
for (const file of sourceFiles) {
  const name = relative(file);
  const text = readFileSync(file, 'utf8');
  for (const pkg of CJS_PACKAGES) {
    const namedImport = new RegExp(`import\\s*\\{[^}]*\\}\\s*from\\s*['"]${pkg}['"]`);
    if (namedImport.test(text)) {
      fail(
        `${name} 用命名导入引入 CommonJS 包 ${pkg}，Node 运行时会报 SyntaxError（改用默认导入）`,
      );
    }
  }
}

// (g) 密钥扫描
const secretPatterns = [
  /(?:app_?secret|appSecret|SECRET)\s*[:=]\s*['"][A-Za-z0-9_-]{16,}['"]/i,
  /sk-[A-Za-z0-9]{20,}/,
  /cli_[a-z0-9]{16,}/,
];
const scanned = [
  ...sourceFiles,
  ...walk(path.join(root, 'workflows')),
  ...walk(path.join(root, 'deploy')),
];
for (const file of scanned) {
  const name = relative(file);
  if (name.endsWith('.example') || name.includes('file-schemas')) continue;
  const text = readFileSync(file, 'utf8');
  if (name.startsWith('compute/src/') || name.startsWith('bridge/src/')) continue;
  for (const pattern of secretPatterns) {
    if (pattern.test(text)) fail(`${name} 疑似包含密钥（G-05）`);
  }
}

// (i) 契约文件存在
const contractsDir = path.join(root, 'docs', 'contracts');
if (existsSync(contractsDir)) {
  const contractFiles = readdirSync(contractsDir).filter((file) => file.endsWith('.json'));
  if (contractFiles.length === 0) warnings.push('docs/contracts/ 里还没有 Schema 文件');
} else {
  fail('缺少 docs/contracts/（E-11）');
}

// (j) 重复代码：8 行窗口的归一化行重复率，阈值 5%（Z-13 轻量档）
const dedupeFiles = sourceFiles.filter((file) => !file.endsWith('.d.ts'));
const windowSize = 8;
const seen = new Map();
let totalWindows = 0;
let duplicateWindows = 0;
for (const file of dedupeFiles) {
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const windows = new Set();
  for (let index = 0; index + windowSize <= lines.length; index += 1) {
    windows.add(lines.slice(index, index + windowSize).join('\n'));
  }
  for (const window of windows) {
    totalWindows += 1;
    seen.set(window, (seen.get(window) ?? 0) + 1);
  }
}
for (const count of seen.values()) {
  if (count > 1) duplicateWindows += 1;
}
const duplication = totalWindows === 0 ? 0 : duplicateWindows / totalWindows;
if (duplication > 0.05) {
  fail(`重复代码率 ${(duplication * 100).toFixed(1)}% 超过 5%（Z-01.j）`);
}

for (const warning of warnings) console.warn(`warn: ${warning}`);
if (failures.length > 0) {
  for (const failure of failures) console.error(`fail: ${failure}`);
  console.error(`\n架构检查未通过：${failures.length} 项`);
  process.exit(1);
}
console.log(
  `架构检查通过（${workflowFiles.length} 个工作流，${sourceFiles.length} 个源码文件，重复率 ${(duplication * 100).toFixed(1)}%）`,
);
