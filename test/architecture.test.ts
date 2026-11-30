/**
 * 架构守卫：**把分层做成机制，而不是靠自觉**。
 *
 * 这个插件要治的病（抽象分层错误或缺失、重复代码），它自己先得过一遍。所以这里用测试钉住两件事：
 *
 * 1. **依赖方向**：domain 是纯的（不许 import 任何东西），上层只能依赖下层，客户端半不许带宿主
 *    依赖（`node:` / `@deepseek-ai/*` 进不了浏览器产物）。
 * 2. **文件预算**：单文件超过 500 行就会红——"洋洋洒洒一个文件"是需要被拦住的信号，
 *    它必须有个会响的报警器，否则下次又会堆回来。
 *
 * 规则只查**运行期 import**；`import type` 会被编译擦除，不构成耦合，因此放行。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { stripComments } from '../src/pro-tester/analysis/imports.js';
import { TOOL_NAMES } from '../src/pro-tester/tools/index.js';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const TESTS = fileURLToPath(new URL('../test/', import.meta.url));
const MAX_LINES = 500;

/** 每一层的规则：允许的包、允许依赖的内部层、能不能用 vendor 共享源码。 */
const LAYER_RULES: Record<string, { external: RegExp[]; internal: string[]; vendor?: boolean }> = {
  // 领域层必须是纯的：不读文件、不碰框架、不认识 React。方法论只有一段文本，谁也不依赖。
  domain: { external: [], internal: ['domain'] },
  method: { external: [], internal: [] },
  // 上游缺类型的垫片（`src/types/<包名>/index.d.ts`，登记在 `test/type-shims.test.ts` 的白名单里）：
  // 纯 `declare module`，谁也不依赖，也不许被运行期 import。
  types: { external: [], internal: [] },
  // 事实层：宿主机械地看代码（读文件、跑命令）。
  analysis: { external: [/^node:/], internal: ['domain', 'method', 'analysis'] },
  utils: { external: [/^node:/, /^react$/, /^react-dom(\/.*)?$/], internal: ['utils'] }, // vendored 共享代码，不参与业务分层
  persistence: { external: [/^node:/, /^@deepseek-ai\/dsh-atomic-write$/], internal: ['domain', 'persistence'] },
  git: { external: [/^node:/], internal: ['domain', 'analysis', 'git'] },
  // `reporting` 在允许之列：交付编排（dispatch/deliver-report.ts）要渲染报告，而它是纯函数
  // （domain + method）。反过来才是错的：编排住在 reporting 里只能靠注入回调绕过分层（真发现：两处各写一遍）。
  dispatch: { external: [], internal: ['domain', 'persistence', 'method', 'analysis', 'reporting', 'dispatch'] },
  reporting: { external: [], internal: ['domain', 'method', 'reporting'] },
  tools: { external: [/^@deepseek-ai\/dsh-tools$/], internal: ['domain', 'persistence', 'git', 'dispatch', 'reporting', 'method', 'analysis', 'tools'] },
  'panel-rpc': { external: [], internal: ['domain', 'persistence', 'git', 'dispatch', 'reporting', 'method', 'analysis', 'panel-rpc'] },
  host: { external: [/^node:/, /^@deepseek-ai\//], internal: ['domain', 'persistence', 'git', 'dispatch', 'method', 'tools', 'panel-rpc', 'reporting', 'analysis', 'utils', 'host'] },
  // 客户端半（含入口 client.tsx）：只能 import react、内部纯层与 vendored utils。
  // **`method` 不在允许之列**（真发现）：面板只要几个显示名，从前却因为阶段表/策略表长在 `method/` 里
  // 而把整段 skill 正文（几万字的纪律文本）一起拉进浏览器包。数据下沉到 `domain/`，客户端半不再认识 method。
  panel: { external: [/^react$/, /^react-dom(\/.*)?$/], internal: ['domain', 'panel', 'utils'] },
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
  // 两棵子树整棵算一层，不按第二段当层名：`utils`（vendored 共享代码，见 src/utils/README.md）与
  // `types`（上游缺类型的垫片，登记在 test/type-shims.test.ts）——后者的第二段是 `@scope`，
  // 按老规则会得到一层叫 `@deepseek-ai` 的"层"。
  if (rel[0] === 'utils' || rel[0] === 'types') return rel[0]!;
  return rel[1]!;
}

/**
 * 一份文件里的 import/export 引用。
 *
 * **按全文扫（语句可以跨行），不按行扫**：`import {\n  a,\n} from 'x'` 的 `from` 在下一行上——
 * 逐行匹配会整条看不见，于是同一处违规写成单行就红、被格式化拆成多行就绿（守卫能被绕过）。
 * 语句仍然要求**从行首开始**（允许缩进）：注释里引用 `import … from '…'` 不该算成真实依赖。
 *
 * 另外两句也在扫：副作用 `import 'x'`、动态 `import('x')`——后者在运行期真的会加载那个模块。
 */
function importsOf(file: string): { specifier: string; typeOnly: boolean; line: number }[] {
  // 注释先剥掉（共享实现）：注释里引用 `import('x')`（这个守卫自己的文档就这么写）不是依赖。
  const text = stripComments(readFileSync(file, 'utf8'));
  const refs: { specifier: string; typeOnly: boolean; line: number }[] = [];
  const push = (specifier: string, typeOnly: boolean, index: number) => refs.push({ specifier, typeOnly, line: text.slice(0, index).split('\n').length });

  for (const match of text.matchAll(/(?:^|\n)[ \t]*(?:import|export)\s+(type\s+)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]/g)) {
    push(match[2]!, Boolean(match[1]), (match.index ?? 0) + (match[0].startsWith('\n') ? 1 : 0));
  }
  for (const match of text.matchAll(/(?:^|\n)[ \t]*import\s*['"]([^'"]+)['"]/g)) push(match[1]!, false, match.index ?? 0);
  for (const match of text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) push(match[1]!, false, match.index ?? 0);
  return refs;
}

const sourceFiles = (): string[] => walk(SRC).filter((file) => /\.(ts|tsx)$/.test(file));

/** 相对 import → 磁盘文件（`.js` 说明符指向 `.ts`/`.tsx` 是这套代码的常态）。 */
function resolveLocal(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * **从 `src/client.tsx` 出发可达的源文件集合**——客户端半的真实边界。
 *
 * 为什么不按层名白名单：`utils/` 同时服务两半（`diag.ts` 既进宿主也进浏览器），按层过滤会整层放水。
 * 真发现 f_7c64874f：往 `utils/diag.ts` 加一行 `import { statSync } from 'node:fs'`，旧守卫 9/9 全绿，
 * 只有 build 才会报 `Could not resolve "node:fs"`。现在边界是**可达性**：浏览器产物里进得去的文件，
 * 一个都不许出现 `node:` / `@deepseek-ai/*` 的运行期 import。
 */
function clientReachable(): Set<string> {
  const seen = new Set<string>();
  const queue = [join(SRC, 'client.tsx')];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { specifier, typeOnly } of importsOf(file)) {
      if (typeOnly || !specifier.startsWith('.')) continue;
      const target = resolveLocal(file, specifier);
      if (target) queue.push(target);
    }
  }
  return seen;
}

test('依赖方向：domain 是纯的，上层只依赖下层，客户端半不带宿主依赖', () => {
  const violations: string[] = [];
  for (const file of sourceFiles()) {
    const srcLayer = layerOf(file);
    const rule = LAYER_RULES[srcLayer];
    assert.ok(rule, `没有为 ${relative(SRC, file)} 定义分层规则——新增一层要同时加规则`);
    for (const { specifier, typeOnly, line } of importsOf(file)) {
      if (specifier.startsWith('.')) {
        const target = resolve(dirname(file), specifier);
        const relToSrc = relative(SRC, target);
        const parts = relToSrc.split(sep);
        if (relToSrc.startsWith('..')) {
          if (!typeOnly) violations.push(`${relative(SRC, file)}:${line} 引用了 src 之外的路径（${specifier}）`);
          continue;
        }
        const targetLayer = parts[0] === 'pro-tester' ? parts[1] : layerOf(target);
        // 禁止服务端（host / panel-rpc）反向依赖浏览器 panel/（即使 import type 也不允许：跨端类型应下沉到 domain/）。
        if ((srcLayer === 'host' || srcLayer === 'panel-rpc') && targetLayer === 'panel') {
          violations.push(`${relative(SRC, file)}:${line} 服务端层 ${srcLayer} 不允许反向引用 panel/（${specifier}），请将跨端类型下沉到 domain/`);
          continue;
        }
        if (typeOnly) continue; // 其余层的类型 import 会被擦除，不构成运行期耦合。
        if (!rule.internal.includes(targetLayer!)) {
          violations.push(`${relative(SRC, file)}:${line} 依赖了 ${targetLayer} 层（${specifier}）——不允许（允许：${rule.internal.join(', ') || '仅自身'}）`);
        }
        continue;
      }
      if (typeOnly) continue;
      // 包依赖
      if (!rule.external.some((pattern) => pattern.test(specifier))) {
        violations.push(`${relative(SRC, file)}:${line} 依赖了包 ${specifier}——这一层不允许`);
      }
    }
  }
  assert.deepEqual(violations, [], `依赖方向被破坏：\n${violations.join('\n')}`);
});

test('模块图无环：运行期本地 import 禁止形成任何层内或跨层循环依赖（Tarjan SCC）', () => {
  const files = sourceFiles();
  const adj = new Map<string, string[]>();
  for (const file of files) {
    const edges: string[] = [];
    for (const { specifier, typeOnly } of importsOf(file)) {
      if (typeOnly || !specifier.startsWith('.')) continue;
      const target = resolveLocal(file, specifier);
      if (target) edges.push(target);
    }
    adj.set(file, edges);
  }
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[] = [];

  const strongConnect = (v: string): void => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1 || (scc.length === 1 && (adj.get(v) ?? []).includes(v))) {
        cycles.push(scc.map((f) => relative(SRC, f)).sort().join(' ↔ '));
      }
    }
  };
  for (const file of files) if (!indices.has(file)) strongConnect(file);
  assert.deepEqual(cycles, [], `发现运行期 ESM 循环依赖：\n${cycles.join('\n')}`);
});

test('客户端半不许出现 node:/DSH 包（按从 client.tsx 可达的真实文件集合，含 utils 层）', () => {
  const reachable = clientReachable();
  // 自检：可达集合里必须有 utils 层——client.tsx 引了 diag / right-panel / rpc-error / dock，
  // 否则守卫又退化成了"按目录白名单"，utils 层会整层漏掉（真发现 f_7c64874f）。
  const utilsFiles = [...reachable].filter((file) => relative(SRC, file).startsWith(`utils${sep}`));
  // 阈值跟着客户端真实的 import 图走：从前是 diag / right-panel / rpc-error / dock 四个（面板挂在右侧栏里），
  // 现在面板住进对话视图，只剩 diag 与 rpc-error 两个。**要守的是"utils 层确实进了集合"这件事**
  //（否则这个守卫会退化成按目录白名单），不是那个数字本身。
  assert.ok(utilsFiles.length >= 2, `客户端可达集合里必须包含 utils/ 的模块（实际 ${utilsFiles.length} 个）`);
  assert.ok([...reachable].some((file) => file.endsWith('diag.ts')), 'client.tsx 引了 utils/diag.ts，可达集合里必须有它');

  const bad: string[] = [];
  for (const file of reachable) {
    for (const { specifier, typeOnly, line } of importsOf(file)) {
      if (typeOnly) continue;
      if (specifier.startsWith('node:') || specifier.startsWith('@deepseek-ai/')) bad.push(`${relative(SRC, file)}:${line} → ${specifier}`);
    }
  }
  assert.deepEqual(bad, [], `客户端半带上了宿主依赖（浏览器产物会白屏/构建失败）：\n${bad.join('\n')}`);
});

test('「在跑」只有一份判据：别处不许再写 state === queued / running', () => {
  // 这两个状态合起来只有一个含义——"在跑"。它曾经散在 7 个地方（阶段推导、宿主重启的遗留清理、
  // 面板轮询与逐条 loading、报告的方向覆盖、tester_status 的下一步、verify 的"名存实亡"判据），
  // 各写一遍、各自演化：加一个状态变体（比如 paused）时七处会各错一遍。
  // 判据的家是 `domain/run.ts` 的 `isTaskActive` / `hasActiveTasks`，别处只能调它。
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const rel = relative(SRC, file);
    if (rel.startsWith(`pro-tester${sep}domain${sep}`)) continue; // 判据自己就在这一层。
    stripComments(readFileSync(file, 'utf8'))
      .split('\n')
      .forEach((line, index) => {
        if (!line.includes("'queued'") || !line.includes("'running'")) return;
        // 只看**比较/筛选**的形状：类型联合（`'queued' | 'running' | …`）是另一回事，放行。
        if (!/===|!==|\.some\(|\.filter\(/.test(line)) return;
        offenders.push(`${rel}:${index + 1} ${line.trim().slice(0, 90)}`);
      });
  }
  assert.deepEqual(offenders, [], `"在跑"的判据只有一份（domain/run.ts 的 isTaskActive / hasActiveTasks）：\n${offenders.join('\n')}`);
});

test('文件预算：任何一个源文件都不许超过 500 行', () => {
  const oversized = walk(SRC)
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .map((file) => ({ file, lines: readFileSync(file, 'utf8').split('\n').length }))
    .filter(({ lines }) => lines > MAX_LINES);
  assert.deepEqual(oversized, [], `这些文件该拆了（预算 ${MAX_LINES} 行）：${oversized.map((item) => `${relative(SRC, item.file)}(${item.lines})`).join(', ')}`);
});

test('测试文件同样有预算：单个测试文件不超过 500 行', () => {
  const oversized = walk(TESTS)
    .filter((file) => /\.ts$/.test(file))
    .map((file) => ({ file, lines: readFileSync(file, 'utf8').split('\n').length }))
    .filter(({ lines }) => lines > MAX_LINES);
  assert.deepEqual(oversized, [], `测试文件该拆了（预算 ${MAX_LINES} 行）：${oversized.map((item) => `${relative(TESTS, item.file)}(${item.lines})`).join(', ')}`);
});

test('仓库自包含：源码不许再引用 vendor/plugin-shared', () => {
  const offenders = sourceFiles()
    .filter((file) => readFileSync(file, 'utf8').includes('vendor/plugin-shared'))
    .map((file) => relative(SRC, file));
  assert.deepEqual(offenders, [], `这些文件还在引用 vendor/plugin-shared（应改用 src/utils/*）：${offenders.join(', ')}`);
});

test('vendored 共享代码带着出处标记（同步纪律的锚点）', () => {
  const vendored = sourceFiles().filter((file) => relative(SRC, file).startsWith(`utils${sep}`));
  assert.ok(vendored.length >= 5, `src/utils 下的 vendored 文件不该少于 5 个，实际 ${vendored.length}`);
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

test('守卫自己也要能看见多行 / 动态 import：单行写得出的违规，拆成多行也必须红', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const root = mkdtempSync(join(tmpdir(), 'guard-imports-'));
  const sample = join(root, 'sample.ts');
  // 三处违规：多行 import（`from` 在第三行）、`import type`（类型，应当放行）、动态 import。
  writeFileSync(
    sample,
    [
      "import {",
      '  readFileSync,',
      "} from 'node:fs';",
      "import type { Run } from './domain/types.js';",
      "const lazy = async () => import('./persistence/run-store.js');",
      '// 注释里提一句 import(\'./不该算.js\') 不算依赖',
    ].join('\n') + '\n',
  );
  const found = importsOf(sample);
  assert.deepEqual(
    found.map((entry) => `${entry.specifier}${entry.typeOnly ? '(type)' : ''}@${entry.line}`),
    ['node:fs@1', './domain/types.js(type)@4', './persistence/run-store.js@5'],
    '多行 import 要看见、import type 要标出来、动态 import 要算；注释里的不算',
  );
});
