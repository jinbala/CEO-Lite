#!/usr/bin/env node
/**
 * 把 workflows/*.json 导入 n8n，并处理 Execute Workflow 的 ID 注入与激活。
 *
 * 用法（在服务器上，仓库挂在 /w，data/files 挂在 /files）：
 *   docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
 *     -v "$HOME/ceo-lite/app:/w" -v "$HOME/ceo-lite/data/files:/files" \
 *     node:22-bookworm-slim node /w/tools/deploy/import-workflows.mjs
 *
 * 为什么需要它：n8n 的 Execute Workflow 节点只能按工作流 ID 引用，
 * 而 ID 要导入后才有；所以先导入子流程，再把 ID 填回主流程。
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const WORKFLOW_DIR = '/w/workflows';
const STAGE_DIR = '/files/wf';
const CONTAINER = 'ceo-lite-n8n';

function docker(args, options = {}) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe', ...options });
}

function n8n(args) {
  return docker(['exec', CONTAINER, 'n8n', ...args]);
}

function listWorkflows() {
  const output = n8n(['list:workflow']);
  const map = new Map();
  for (const line of output.split('\n')) {
    const [id, ...rest] = line.split('|');
    const name = rest.join('|').trim();
    if (id !== undefined && name !== '') {
      map.set(name, id.trim());
    }
  }
  return map;
}

/** 只清理本项目这几条工作流的旧副本，避免重复导入后 ID 引用错乱。 */
function removeExisting(names) {
  const existing = listWorkflows();
  for (const name of names) {
    const id = existing.get(name);
    if (id === undefined) {
      continue;
    }
    try {
      n8n(['unpublish:workflow', `--id=${id}`]);
    } catch {
      // 未发布过的工作流 unpublish 会失败，忽略
    }
    try {
      n8n(['delete:workflow', `--id=${id}`]);
      console.log(`removed existing: ${name} (${id})`);
    } catch {
      console.log(`cannot delete ${name} (${id})，可能被其它工作流引用`);
    }
  }
}

function importFile(file) {
  return n8n(['import:workflow', `--input=${path.posix.join(STAGE_DIR, file)}`]);
}

mkdirSync(STAGE_DIR, { recursive: true });

const files = readdirSync(WORKFLOW_DIR).filter((name) => name.endsWith('.json'));
const subFlows = files.filter((name) => name.startsWith('[子]'));
const mainFlows = files.filter((name) => !name.startsWith('[子]'));

removeExisting(files.map((file) => file.replace(/\.json$/, '')));

for (const file of subFlows) {
  copyFileSync(path.join(WORKFLOW_DIR, file), path.join(STAGE_DIR, file));
  importFile(file);
  console.log(`imported sub: ${file}`);
}

const ids = listWorkflows();
console.log(`workflow ids: ${[...ids.entries()].map(([k, v]) => `${k}=${v}`).join(', ')}`);

// n8n 2.x：被引用的子流程必须先发布，主流程才能激活。
// 子流程之间有依赖（F7 → 模型调用/发消息/写日志），按依赖一趟趟发，直到不再前进。
const subPublished = new Set();
for (let pass = 0; pass < 4; pass += 1) {
  let progressed = false;
  for (const file of subFlows) {
    const name = file.replace(/\.json$/, '');
    if (subPublished.has(name)) continue;
    const id = listWorkflows().get(name);
    if (id === undefined) continue;
    try {
      n8n(['publish:workflow', `--id=${id}`]);
      subPublished.add(name);
      progressed = true;
      console.log(`published sub: ${name} (${id})`);
    } catch {
      // 依赖还没发布，下一趟再试
    }
  }
  if (!progressed) break;
}
for (const file of subFlows) {
  const name = file.replace(/\.json$/, '');
  if (!subPublished.has(name)) {
    console.error(`子流程发布失败：${name}`);
    process.exitCode = 1;
  }
}

const subIds = new Map();
for (const file of subFlows) {
  const name = file.replace(/\.json$/, '');
  const latest = listWorkflows().get(name);
  if (latest !== undefined) {
    subIds.set(name, latest);
  }
}

for (const file of mainFlows) {
  const raw = readFileSync(path.join(WORKFLOW_DIR, file), 'utf8');
  const workflow = JSON.parse(raw);
  let missing = false;
  for (const node of workflow.nodes) {
    if (node.type !== 'n8n-nodes-base.executeWorkflow') {
      continue;
    }
    const wanted = node.parameters?.workflowId?.cachedResultName ?? '';
    const id = subIds.get(wanted);
    if (id === undefined) {
      console.error(`缺少子流程：${wanted}（节点 ${node.name}）`);
      missing = true;
      continue;
    }
    node.parameters.workflowId = { __rl: true, value: id, mode: 'id', cachedResultName: wanted };
  }
  if (missing) {
    process.exitCode = 1;
    continue;
  }
  writeFileSync(path.join(STAGE_DIR, file), JSON.stringify(workflow, null, 2), 'utf8');
  importFile(file);
  console.log(`imported main: ${file}`);
}

const finalIds = listWorkflows();
for (const file of mainFlows) {
  const name = file.replace(/\.json$/, '');
  const id = finalIds.get(name);
  if (id === undefined) {
    console.error(`导入后找不到工作流：${name}`);
    process.exitCode = 1;
    continue;
  }
  n8n(['publish:workflow', `--id=${id}`]);
  console.log(`published: ${name} (${id})`);
}
