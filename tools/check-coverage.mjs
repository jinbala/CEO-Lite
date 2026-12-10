#!/usr/bin/env node
/**
 * 覆盖率门槛（Z-02、Z-13）。
 * P0/P1 轻量档：整体行覆盖率 ≥ 70%；核心五个模块分支覆盖率 ≥ 85%。
 * 进入 P2 时把这里的分支门槛调到 95%（标准档，Z-02）。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const summaryPath = path.join(root, 'coverage', 'coverage-summary.json');
if (!existsSync(summaryPath)) {
  console.error('没有 coverage/coverage-summary.json，先跑 npm run coverage');
  process.exit(1);
}
const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));

const OVERALL_LINES = 70;
const CORE_BRANCHES = 85;
const coreModules = [
  'compute/src/modules/restock/',
  'compute/src/modules/import/',
  'compute/src/modules/inventory/',
  'compute/src/modules/usage/',
  'compute/src/modules/watchdog/',
];

const failures = [];
const overall = summary.total;
if (!overall) {
  console.error('coverage-summary.json 缺少 total');
  process.exit(1);
}
if (overall.lines.pct < OVERALL_LINES) {
  failures.push(`整体行覆盖率 ${overall.lines.pct}% < ${OVERALL_LINES}%`);
}

for (const moduleDir of coreModules) {
  const files = Object.entries(summary).filter(
    ([file]) =>
      file !== 'total' &&
      file
        .split(path.sep)
        .join('/')
        .includes(moduleDir.replace(/^compute\//, '')),
  );
  if (files.length === 0) continue;
  const covered = files.reduce((sum, [, data]) => sum + data.branches.covered, 0);
  const total = files.reduce((sum, [, data]) => sum + data.branches.total, 0);
  const pct = total === 0 ? 100 : Math.round((covered / total) * 10000) / 100;
  if (pct < CORE_BRANCHES) {
    failures.push(`${moduleDir} 分支覆盖率 ${pct}% < ${CORE_BRANCHES}%`);
  } else {
    console.log(`ok: ${moduleDir} 分支覆盖率 ${pct}%`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`fail: ${failure}`);
  process.exit(1);
}
console.log(`覆盖率门槛通过（整体行 ${overall.lines.pct}%，核心模块分支 ≥ ${CORE_BRANCHES}%）`);
