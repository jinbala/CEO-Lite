import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, '../..');
const requirementsPath = resolve(root, '最终需求文档.md');
const traceabilityPath = resolve(root, 'docs/traceability.md');
const acceptancePath = resolve(root, 'tests/acceptance/README.md');

const requirementIdPattern =
  /\b(?:EP-F\d+-\d+[a-z]?|AC-F\d+-\d+[a-z]?|DoD-\d+[a-z]?|INV-\d+[a-z]?|F\d+-\d+[a-z]?|[EMXGTZ]-\d+(?:-\d+)?[a-z]?|V\d+(?:-\d+)?[a-z]?(?![.\d]))\b/g;
const acceptanceIdPattern = /\bAC-F\d+-\d+[a-z]?\b/g;

async function walk(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (entry.isFile() && entry.name.toLowerCase() === 'readme.md') files.push(path);
  }
  return files;
}

function uniqueMatches(text: string, pattern: RegExp): string[] {
  return [...new Set(text.match(pattern) ?? [])].sort((a, b) => a.localeCompare(b));
}

function relativeMarkdownTargets(markdown: string): string[] {
  const targets: string[] = [];
  const inlineLink = /!?\[[^\]]*\]\(\s*(<[^>]*>|(?:\\.|[^\s)])+)(?:\s+[^)]*)?\)/g;
  for (const match of markdown.matchAll(inlineLink)) {
    let target = match[1];
    if (target === undefined) continue;
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    target = target.replaceAll('\\ ', ' ').trim();
    if (
      !target ||
      target.startsWith('#') ||
      /^[a-z][a-z\d+.-]*:/i.test(target) ||
      target.startsWith('//')
    )
      continue;
    targets.push(target);
  }
  return targets;
}

function normalizedId(id: string): string {
  return id.toUpperCase();
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR'
    )
      return false;
    throw error;
  }
}

async function main(): Promise<void> {
  const [requirements, traceability, acceptance] = await Promise.all([
    readFile(requirementsPath, 'utf8'),
    readFile(traceabilityPath, 'utf8'),
    readFile(acceptancePath, 'utf8'),
  ]);
  const registered = new Set(uniqueMatches(traceability, requirementIdPattern).map(normalizedId));
  const requirementIds = uniqueMatches(requirements, requirementIdPattern);
  const unregistered = requirementIds.filter((id) => !registered.has(normalizedId(id)));
  const acceptanceIds = uniqueMatches(acceptance, acceptanceIdPattern);
  const unmatchedAcceptanceIds = acceptanceIds.filter((id) => !registered.has(normalizedId(id)));

  const readmes = await walk(root);
  const missingLinks: string[] = [];
  for (const readme of readmes) {
    const markdown = await readFile(readme, 'utf8');
    for (const target of relativeMarkdownTargets(markdown)) {
      let decodedTarget: string;
      try {
        decodedTarget = decodeURIComponent(target.split(/[?#]/, 1)[0] ?? '');
      } catch {
        missingLinks.push(`${relative(root, readme)}: invalid URI escape in ${target}`);
        continue;
      }
      if (!decodedTarget) continue;
      const destination = isAbsolute(decodedTarget)
        ? resolve(root, `.${decodedTarget}`)
        : resolve(dirname(readme), decodedTarget);
      if (!(await pathExists(destination))) {
        const displayPath = relative(root, readme).split(sep).join('/');
        missingLinks.push(`${displayPath}: ${target}`);
      }
    }
  }

  let failed = false;
  console.log(
    `静态追溯检查：需求编号 ${requirementIds.length} 个，追溯矩阵登记 ${registered.size} 个；验收清单 AC ${acceptanceIds.length} 个；README 文档 ${readmes.length} 份。`,
  );
  if (unregistered.length > 0) {
    failed = true;
    console.error(
      `追溯矩阵未登记的最终需求编号（${unregistered.length}）：${unregistered.join(', ')}`,
    );
  }
  if (unmatchedAcceptanceIds.length > 0) {
    failed = true;
    console.error(
      `验收清单 AC 未在追溯矩阵中显式匹配覆盖（${unmatchedAcceptanceIds.length}）：${unmatchedAcceptanceIds.join(', ')}`,
    );
  }
  if (missingLinks.length > 0) {
    failed = true;
    console.error(
      `README 文档中的相对 Markdown 链接目标不存在（${missingLinks.length}）：\n${missingLinks.map((link) => `- ${link}`).join('\n')}`,
    );
  }
  console.log('注意：以上仅为静态编号与链接检查，不代表业务测试或验收通过。');
  if (failed) process.exitCode = 1;
  else console.log('静态编号与链接检查通过。');
}

await main();
