/**
 * 运行期入口的发现：**谁是被真正执行的那个文件**。
 *
 * 为什么要单独一层：两份事实都要用它——`facts/tests.ts` 拿它把"测试加载了构建产物 ⇒ 产物入口可达
 * 的源码也算被测试跑过"，`facts/deletable.ts` 拿它把"从运行期入口走不到的源文件"列出来。
 * 各写一份的话，"哪些文件算入口"就会有两个答案（`analysis/imports.ts` 顶部记过同一类事故）。
 *
 * 判据来源（每一条都写进 `why`，读事实的人能自己核）：
 *
 * 1. `package.json`：`main` / `module` / `types` / `exports` / `bin`；
 * 2. `package.json` 的 `scripts` 里能落到磁盘上的文件（`node build.mjs`、`node scripts/x.mjs`）；
 * 3. 构建配置里的 `entryPoints`（产物 → 源码入口，`bundleEntries`）；
 * 4. 惯例目录 `bin/`、`scripts/`，以及 Python 惯例（`main.py` / `app.py` / `manage.py`）；
 * 5. 兜底：`src/index.ts(x)` / `index.ts(x)`。
 *
 * **静态图照不到的东西必须说出来**（`NOT_STATIC_NOTE`）：插件按名字加载、prompt 写着
 * `bash skills/x.sh`、配置里写路径字符串、宿主按约定找文件——这些是真触发路径，import 图里没有。
 * 谁都不许拿"入口走不到"直接当"可以删"：那条结论要靠真删 + 跑全量测试（策略 skill 里写着怎么跑）。
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isSourceFile, listAllFilesUnder } from './fs.js';
import type { SourceAccess } from './imports.js';

/** 一个入口：它在磁盘上的文件 + "凭什么说它是入口"。 */
export interface EntryPoint {
  /** 入口文件（绝对路径）；`bin/*.sh` 这种不是 JS/TS 的也在里面——它们是**触发路径**，只是 import 图里没有边。 */
  file: string;
  why: string;
}

/** 构建产物 → 它的源码入口（`build.mjs` 的 entryPoints）。 */
export interface BundleEntry {
  /** 产物路径（相对仓库根，如 `lib/index.js`）。 */
  output: string;
  /** 入口源码（绝对路径，如 `<repo>/src/index.ts`）。 */
  source: string;
}

/**
 * 静态 import 图**照不到**的触发路径。事实原文会带上它——不写这段，"不可达"会被读成"死代码"，
 * 而这份事实只到"没有任何运行期入口 import 得到它"。
 */
export const NOT_STATIC_NOTE =
  '走不到 ≠ 可以删：插件/工具按名字加载、prompt 与文档里的路径字符串、配置项、宿主约定、shell 脚本互调都不在 import 图里（下面那份"名字有没有在别处出现"就是查这个）。';

/** 读 `package.json`（读不了 / 不是合法 JSON 时给 null，不猜）。 */
function readPackage(repoRoot: string, source: SourceAccess): Record<string, unknown> | null {
  const file = source.read(join(repoRoot, 'package.json'));
  if (!file.ok) return null;
  try {
    const parsed = JSON.parse(file.text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 产物路径 → 源码路径：`lib/index.js` → `src/index.ts`。
 *
 * 构建产物本身也是真入口（宿主加载的就是它），但**可达性要在源码上看**——读 `lib/` 里那 400KB
 * 打包结果推不出"哪些源文件被用到了"。映射不上就返回产物本身，`why` 里已经写清是哪个产物。
 */
export function sourceOf(output: string, repoRoot: string): string {
  const clean = output.replace(/^\.\//, '');
  const candidates = [
    clean.replace(/\.js$/, '.ts'),
    clean.replace(/\.js$/, '.tsx'),
    clean.replace(/^lib\//, 'src/').replace(/\.js$/, '.ts'),
    clean.replace(/^lib\//, 'src/').replace(/\.js$/, '.tsx'),
    clean.replace(/^dist\//, 'src/').replace(/\.js$/, '.ts'),
    clean.replace(/^lib\//, 'src/'),
  ];
  for (const candidate of candidates) if (candidate !== clean && existsSync(resolve(repoRoot, candidate))) return resolve(repoRoot, candidate);
  return resolve(repoRoot, clean);
}

/** 展开 `exports` 字段（字符串、条件对象、子路径映射都见过）。 */
function exportStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) exportStrings(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) exportStrings(item, out);
  return out;
}

/** `scripts` 里指向磁盘文件的命令（`node build.mjs` / `tsx scripts/x.ts`）→ 那些文件。 */
function scriptTargets(repoRoot: string, scripts: Record<string, unknown>): EntryPoint[] {
  const out: EntryPoint[] = [];
  for (const [name, raw] of Object.entries(scripts)) {
    if (typeof raw !== 'string') continue;
    for (const token of raw.split(/[\s&|;]+/)) {
      const clean = token.replace(/^["']|["']$/g, '');
      // `--test` / `-q` 这类参数不是文件；`test/*.test.ts` 这种通配由各自的测试入口覆盖。
      if (!clean || clean.startsWith('-') || clean.includes('*') || !/\.\w+$/.test(clean)) continue;
      const full = resolve(repoRoot, clean);
      if (existsSync(full)) out.push({ file: full, why: `package.json scripts.${name}（${raw}）` });
    }
  }
  return out;
}

/** 构建配置里的 entryPoints：`entryPoints: ['src/index.ts']` + `outfile: 'lib/index.js'`。 */
export function bundleEntries(repoRoot: string, source: SourceAccess): BundleEntry[] {
  const entries: BundleEntry[] = [];
  for (const config of ['build.mjs', 'esbuild.config.mjs', 'esbuild.mjs', 'build.js']) {
    const file = source.read(join(repoRoot, config));
    if (!file.ok) continue;
    const block = /entryPoints:\s*\[([^\]]*)\][\s\S]*?outfile:\s*['"]([^'"]+)['"]/g;
    for (const match of file.text.matchAll(block)) {
      for (const raw of match[1]!.matchAll(/['"]([^'"]+)['"]/g)) {
        const entry = resolve(repoRoot, raw[1]!);
        if (existsSync(entry)) entries.push({ output: match[2]!, source: entry });
      }
    }
  }
  if (entries.length) return entries;
  // 兜底：读不出构建配置时按 `package.json` 的 main / exports 认产物，再按命名约定映射源码。
  const pkg = readPackage(repoRoot, source);
  if (!pkg) return entries;
  const outputs = [pkg.main, ...exportStrings(pkg.exports)].filter((value): value is string => typeof value === 'string');
  for (const output of outputs) {
    const sourceFile = sourceOf(output, repoRoot);
    if (existsSync(sourceFile)) entries.push({ output: output.replace(/^\.\//, ''), source: sourceFile });
  }
  return entries;
}

/** 惯例：单文件入口。 */
const CONVENTION_FILES: [string, string][] = [
  ['main.py', 'Python 惯例 main.py'],
  ['app.py', 'Python 惯例 app.py'],
  ['manage.py', 'Python 惯例 manage.py'],
  ['src/main.py', 'Python 惯例 src/main.py'],
  ['src/index.ts', '兜底：src/index.ts'],
  ['src/index.tsx', '兜底：src/index.tsx'],
  ['index.ts', '兜底：index.ts'],
];

/** 惯例：目录入口（`bin/` 里每个可执行脚本都是触发路径）。 */
const CONVENTION_DIRS: [string, string][] = [
  ['bin', '惯例目录 bin/（可执行脚本）'],
  ['scripts', '惯例目录 scripts/（仓库脚本）'],
];

/**
 * 运行期入口清单：**"被真正执行的文件"**——测试不在其中（那是另一条路，见 `facts/tests.ts` 的
 * "被测试引用过"）。同一个文件只出现一次，`why` 取第一次命中的来源。
 */
export function runtimeEntries(repoRoot: string, source: SourceAccess): EntryPoint[] {
  return runtimeEntriesAll(repoRoot, source).graph;
}

/** 全部来源扫一遍（去重、保序）；分类（进图 / 不进图）由 `runtimeEntriesAll` 做。 */
function entriesOf(repoRoot: string, source: SourceAccess): EntryPoint[] {
  const found: EntryPoint[] = [];
  const seen = new Set<string>();
  const push = (file: string, why: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    found.push({ file, why });
  };

  const pkg = readPackage(repoRoot, source);
  if (pkg) {
    for (const key of ['main', 'module', 'types'] as const) {
      const value = pkg[key];
      if (typeof value === 'string') push(sourceOf(value, repoRoot), `package.json ${key}（${value}）`);
    }
    for (const value of exportStrings(pkg.exports)) push(sourceOf(value, repoRoot), `package.json exports（${value}）`);
    const bin = pkg.bin;
    const bins = typeof bin === 'string' ? [bin] : bin && typeof bin === 'object' ? Object.values(bin as Record<string, unknown>) : [];
    for (const value of bins) if (typeof value === 'string') push(sourceOf(value, repoRoot), `package.json bin（${value}）`);
    if (pkg.scripts && typeof pkg.scripts === 'object') for (const entry of scriptTargets(repoRoot, pkg.scripts as Record<string, unknown>)) push(entry.file, entry.why);
  }

  for (const entry of bundleEntries(repoRoot, source)) push(entry.source, `构建配置的 entryPoints（产物 ${entry.output}）`);
  for (const [name, why] of CONVENTION_FILES) {
    const full = resolve(repoRoot, name);
    if (existsSync(full)) push(full, why);
  }
  for (const [dir, why] of CONVENTION_DIRS) for (const file of listAllFilesUnder(resolve(repoRoot, dir), 60)) push(file, why);
  return found;
}

/**
 * 入口分两拨：**进 import 图的**（源码文件）与**不进图的**（`exports` 里的 `./package.json`、
 * `cordis.patch.yml` 这类非源码资产——它们是宿主会读的文件，但不是"执行起点"）。
 * 混在一起会让"运行期入口"这张表看着像假的（首版就是把 `package.json` 自己列成了入口）。
 */
export function runtimeEntriesAll(repoRoot: string, source: SourceAccess): { graph: EntryPoint[]; assets: EntryPoint[] } {
  const all = entriesOf(repoRoot, source);
  return { graph: all.filter((entry) => isSourceFile(entry.file)), assets: all.filter((entry) => !isSourceFile(entry.file)) };
}
