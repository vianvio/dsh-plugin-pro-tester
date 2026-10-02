/**
 * 架构守卫：**把分层做成机制，而不是靠自觉**。
 *
 * 这个插件要治的病（抽象分层错误或缺失、重复代码），它自己先得过一遍。所以这里用测试钉住两件事：
 *
 * 1. **依赖方向**：domain 是纯的（不许 import 任何东西），上层只能依赖下层，客户端半不许带宿主
 *    依赖（`node:` / `@deepseek-ai/*` 进不了浏览器产物）。
 * 2. **文件预算**：单文件超过 260 行就会红——"洋洋洒洒一个文件"是需要被拦住的信号，
 *    它必须有个会响的报警器，否则下次又会堆回来。
 *
 * 规则只查**运行期 import**；`import type` 会被编译擦除，不构成耦合，因此放行。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const TESTS = fileURLToPath(new URL('../test/', import.meta.url));
const MAX_LINES = 260;

/** 每一层的规则：允许的包、允许依赖的内部层、能不能用 vendor 共享源码。 */
const LAYER_RULES: Record<string, { external: RegExp[]; internal: string[]; vendor?: boolean }> = {
  // 领域层必须是纯的：不读文件、不碰框架、不认识 React。
  domain: { external: [], internal: ['domain'] },
  // 方法论只有一段文本，谁也不依赖。
  method: { external: [], internal: [] },
  // 事实层：宿主机械地看代码（读文件、跑命令）。依赖领域类型与方法论文本。
  analysis: { external: [/^node:/], internal: ['domain', 'method', 'analysis'] },
  // vendored 的共享代码（见 src/utils/README.md）：框架级小工具，不参与业务分层。
  utils: { external: [/^node:/, /^react$/, /^react-dom(\/.*)?$/], internal: ['utils'] },
  persistence: { external: [/^node:/, /^@deepseek-ai\/dsh-atomic-write$/], internal: ['domain', 'persistence'] },
  git: { external: [/^node:/], internal: ['domain', 'analysis', 'git'] },
  dispatch: { external: [], internal: ['domain', 'persistence', 'method', 'analysis', 'dispatch'] },
  reporting: { external: [], internal: ['domain', 'method', 'reporting'] },
  tools: { external: [/^@deepseek-ai\/dsh-tools$/], internal: ['domain', 'persistence', 'git', 'dispatch', 'reporting', 'method', 'analysis', 'tools'] },
  'panel-rpc': { external: [], internal: ['domain', 'persistence', 'git', 'dispatch', 'reporting', 'method', 'analysis', 'panel-rpc'] },
  host: { external: [/^node:/, /^@deepseek-ai\//], internal: ['domain', 'persistence', 'git', 'dispatch', 'method', 'tools', 'panel-rpc', 'reporting', 'analysis', 'utils', 'host'] },
  // 客户端半（含入口 client.tsx）：只能 import react、内部纯层与 vendored utils。
  panel: { external: [/^react$/, /^react-dom(\/.*)?$/], internal: ['domain', 'method', 'panel', 'utils'] },
};

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function layerOf(file: string): string {
  const rel = relative(SRC, file).split(sep);
  if (rel.length === 1) return rel[0] === 'index.ts' ? 'host' : 'panel';
  // vendored 的共享代码整棵子树算一层（见 src/utils/README.md）。
  if (rel[0] === 'utils') return 'utils';
  return rel[1]!;
}

/** 从一行 import/export 里取模块名；`import type` 标记为类型（不查依赖方向）。 */
function importOn(line: string): { specifier: string; typeOnly: boolean } | null {
  const trimmed = line.trim();
  const sideEffect = /^import\s*['"]([^'"]+)['"]/.exec(trimmed);
  if (sideEffect) return { specifier: sideEffect[1]!, typeOnly: false };
  const imported = /^import\s+(type\s+)?[^'"]*\sfrom\s+['"]([^'"]+)['"]/.exec(trimmed);
  if (imported) return { specifier: imported[2]!, typeOnly: Boolean(imported[1]) };
  const reexported = /^export\s+(type\s+)?[^'"]*\sfrom\s+['"]([^'"]+)['"]/.exec(trimmed);
  if (reexported) return { specifier: reexported[2]!, typeOnly: Boolean(reexported[1]) };
  return null;
}

function importsOf(file: string): { specifier: string; typeOnly: boolean; line: number }[] {
  const refs: { specifier: string; typeOnly: boolean; line: number }[] = [];
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      const found = importOn(line);
      if (found) refs.push({ ...found, line: index + 1 });
    });
  return refs;
}

const sourceFiles = (): string[] => walk(SRC).filter((file) => /\.(ts|tsx)$/.test(file));

test('依赖方向：domain 是纯的，上层只依赖下层，客户端半不带宿主依赖', () => {
  const violations: string[] = [];
  for (const file of sourceFiles()) {
    const rule = LAYER_RULES[layerOf(file)];
    assert.ok(rule, `没有为 ${relative(SRC, file)} 定义分层规则——新增一层要同时加规则`);
    for (const { specifier, typeOnly, line } of importsOf(file)) {
      if (typeOnly) continue; // 类型 import 会被擦除，不构成运行期耦合。
      if (specifier.startsWith('.')) {
        const target = resolve(dirname(file), specifier);
        const relToSrc = relative(SRC, target);
        const parts = relToSrc.split(sep);
        if (relToSrc.startsWith('..')) {
          violations.push(`${relative(SRC, file)}:${line} 引用了 src 之外的路径（${specifier}）`);
          continue;
        }
        const targetLayer = parts[0] === 'pro-tester' ? parts[1] : layerOf(target);
        if (!rule.internal.includes(targetLayer!)) {
          violations.push(`${relative(SRC, file)}:${line} 依赖了 ${targetLayer} 层（${specifier}）——不允许（允许：${rule.internal.join(', ') || '仅自身'}）`);
        }
        continue;
      }
      // 包依赖
      if (!rule.external.some((pattern) => pattern.test(specifier))) {
        violations.push(`${relative(SRC, file)}:${line} 依赖了包 ${specifier}——这一层不允许`);
      }
    }
  }
  assert.deepEqual(violations, [], `依赖方向被破坏：\n${violations.join('\n')}`);
});

test('客户端半不许出现 node:/DSH 包（它们进不了浏览器）', () => {
  const clientFiles = sourceFiles().filter((file) => ['panel', 'domain', 'method'].includes(layerOf(file)) || file.endsWith('client.tsx'));
  const bad: string[] = [];
  for (const file of clientFiles) {
    for (const { specifier, typeOnly, line } of importsOf(file)) {
      if (typeOnly) continue;
      if (specifier.startsWith('node:') || specifier.startsWith('@deepseek-ai/')) bad.push(`${relative(SRC, file)}:${line} → ${specifier}`);
    }
  }
  assert.deepEqual(bad, [], `客户端半带上了宿主依赖：\n${bad.join('\n')}`);
});

test('文件预算：任何一个源文件都不许超过 260 行', () => {
  const oversized = walk(SRC)
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .map((file) => ({ file, lines: readFileSync(file, 'utf8').split('\n').length }))
    .filter(({ lines }) => lines > MAX_LINES);
  assert.deepEqual(oversized, [], `这些文件该拆了（预算 ${MAX_LINES} 行）：${oversized.map((item) => `${relative(SRC, item.file)}(${item.lines})`).join(', ')}`);
});

test('测试文件同样有预算：单个测试文件不超过 260 行', () => {
  const oversized = walk(TESTS)
    .filter((file) => /\.ts$/.test(file))
    .map((file) => ({ file, lines: readFileSync(file, 'utf8').split('\n').length }))
    .filter(({ lines }) => lines > MAX_LINES);
  assert.deepEqual(oversized, [], `测试文件该拆了（预算 ${MAX_LINES} 行）：${oversized.map((item) => `${relative(TESTS, item.file)}(${item.lines})`).join(', ')}`);
});

test('同一张表只有一份定义：类别 / 严重度 / 阶段', () => {
  const files = sourceFiles();
  const count = (pattern: RegExp): string[] => files.filter((file) => pattern.test(readFileSync(file, 'utf8'))).map((file) => relative(SRC, file));
  assert.equal(count(/const KIND_LABEL\b/).length, 1, '类别标签表只能有一份（domain/finding.ts）');
  assert.equal(count(/const SEVERITY_LABEL\b/).length, 1, '严重度标签表只能有一份（domain/finding.ts）');
  assert.equal(count(/export const PHASES\b/).length, 1, '阶段表只能有一份（method/skill.ts）');
  assert.equal(count(/const COLORS\s*=/).length, 1, '配色只能有一份（panel/theme.ts）');
  // 按**形状**再查一遍：重复的标签表只要改个名字（`KIND_LABELS` vs `KIND_LABEL`），
  // 就能绕开按名字的检查。
  assert.equal(count(/\bbug\s*:\s*['"]/).length, 1, '类别标签表只能有一份（按形状查，改名也算重复）');
  assert.equal(count(/\bblocker\s*:\s*['"]/).length, 1, '严重度标签表只能有一份（按形状查）');
});

test('仓库自包含：源码不许再引用 vendor/plugin-shared', () => {
  const offenders = sourceFiles()
    .filter((file) => readFileSync(file, 'utf8').includes('vendor/plugin-shared'))
    .map((file) => relative(SRC, file));
  assert.deepEqual(offenders, [], `这些文件还在引用 vendor/plugin-shared（应改用 src/utils/*）：${offenders.join(', ')}`);
});

test('vendored 共享代码带着出处标记（同步纪律的锚点）', () => {
  const vendored = sourceFiles().filter((file) => relative(SRC, file).startsWith(`utils${sep}`));
  assert.ok(vendored.length >= 10, `src/utils 下的 vendored 文件不该少于 10 个，实际 ${vendored.length}`);
  for (const file of vendored) {
    const first = readFileSync(file, 'utf8').split('\n')[0] ?? '';
    assert.match(first, /^\/\/ vendored：/, relative(SRC, file) + ' 缺 vendored 出处标记——同步纪律靠它');
  }
});

test('分层目录本身是结构的一部分：少一个都要红', () => {
  const dirs = readdirSync(join(SRC, 'pro-tester'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  for (const layer of ['domain', 'method', 'analysis', 'persistence', 'git', 'dispatch', 'reporting', 'tools', 'panel-rpc', 'host', 'panel']) {
    assert.ok(dirs.includes(layer), `分层目录 ${layer}/ 不见了`);
  }
});
