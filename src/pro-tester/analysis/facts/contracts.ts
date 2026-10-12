/**
 * 事实：**对外契约与兼容性**（`contract` 方向用）。
 *
 * 起因是一次真实测试的盲区：那次测试的标题就是「兼容性」，但 peer 范围冲突（`cordis 4.0.2` vs
 * `~4.0.4` → `npm install` 报 ERESOLVE）、被删掉的 `agent/session-start` 事件、被改成 `@mode serial`
 * 的生命周期钩子，**全是各方向顺手碰到的**——没有任何方向在问"这个仓的对外承诺与消费者对不对得上"。
 * 词频也是零：`兼容`/`peer`/`迁移` 在全部方向正文里出现 0 次。
 *
 * 这一份只采**机械可查的对外面**，四类：
 *
 * 1. **包的对外面**：入口（`main`/`module`/`types`/`exports`）、发布内容（`files`）、版本范围
 *    （`peerDependencies`/`dependencies`/`engines`）、版本号；**并且把声明的范围与环境里实装的版本对一遍**
 *    ——这是 ERESOLVE 那次事故的机械形状；
 * 2. **公开导出面**：入口文件里 `export` 出的符号清单（跨版本 diff 的底稿）；
 * 3. **协议与序列化定义点**：`*.schema.json` / `*.proto` / `*.graphql` / OpenAPI，以及代码里的
 *    schema 定义（zod / typebox / JSON Schema 字面量）与消息类型常量；
 * 4. **弃用与版本副本**：`@deprecated` / `deprecated:` 标记；版本号在几个地方各写一遍（漂了就是
 *    "装上去的版本和你以为的不一样"）。
 *
 * **视图选择**（真发现：`source.code()` 把注释与字面量一起掩掉，于是 `@deprecated`（在注释里）与
 * `VERSION = '1.2.3'`（是字面量）两条都扫不到）：导出面与 schema 定义走 `code()`（注释里的示例不算），
 * 版本常量走 `comments()`（字面量还在），弃用标记走 `text()`（**`@deprecated` 就住在注释里**）。
 *
 * 一条口径：**只看仓库根那一份 `package.json` 与范围内的源码**——多包仓库请把范围指到那个包的根，
 * 事实不替你做跨仓库的依赖图（那是 `deps` 的活）。结论归方向 skill：破坏性变更要看有没有消费者。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sourceOf } from '../entries.js';
import { showPath } from '../fs.js';
import { createSourceAccess, type SourceAccess } from '../imports.js';
import { truncatedList, unreadableLines } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_LINES = 25;

/** 协议/序列化的定义点（文件名 + 代码里的 schema 定义）。 */
const SCHEMA_FILE = /\.(?:schema\.json|proto|graphql|openapi\.ya?ml|thrift)$/i;
const SCHEMA_CODE = /\b(?:z\.object|Type\.Object|TypeBox|jsonSchema|rpcMessageSchema|apiSchema|messageSchema|createSchema)\b/g;
/** 弃用标记。 */
const DEPRECATED = /@deprecated|deprecated\s*[:=]\s*true|DEPRECATED/g;
/** 版本号副本：常量与清单里的版本字段。 */
const VERSION_CONST = /\b(?:VERSION|PLUGIN_VERSION|APP_VERSION|SCHEMA_VERSION|FORMAT_VERSION)\b\s*[:=]\s*['"]?([\w.\-+]+)['"]?/g;

/** `exports` 字段展开成路径字符串（字符串、条件对象、子路径映射都见过）。 */
function exportStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') for (const child of Object.values(value as Record<string, unknown>)) exportStrings(child, out);
  return out;
}

/** 版本范围是否覆盖实装版本——只做保守判断：装不上（低于下限）与超出上限两种，判不准就说"判不准"。 */
function rangeVerdict(range: string, installed: string): string {
  const trimmed = range.trim();
  if (trimmed === '*' || trimmed === '' || trimmed.startsWith('file:') || trimmed.startsWith('link:')) return '跳过（不是 semver 范围）';
  const nums = (text: string): number[] => (text.match(/\d+/g) ?? []).map(Number);
  const [major = 0, minor = 0, patch = 0] = nums(installed);
  const lower = /\d+\.\d+\.\d+/.exec(trimmed.replace(/^[~^>=<\s]+/, ''));
  if (lower) {
    const [lMajor = 0, lMinor = 0, lPatch = 0] = nums(lower[0]);
    if (major < lMajor || (major === lMajor && (minor < lMinor || (minor === lMinor && patch < lPatch)))) return `**实装低于下限**（${installed} 不满足 ${trimmed}）`;
  }
  const upper = /<\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(trimmed);
  if (upper) {
    const uMajor = Number(upper[1]);
    const uMinor = upper[2] === undefined ? undefined : Number(upper[2]);
    if (major > uMajor || (major === uMajor && uMinor !== undefined && minor >= uMinor)) return `**实装超出上限**（${installed} 不满足 ${trimmed}）`;
  }
  return '覆盖（保守判断）';
}

export const contractFacts: FactProvider = {
  id: 'contracts',
  label: '对外契约：包的对外面（入口/发布内容/版本范围/版本号）、公开导出面、协议与序列化定义点、弃用标记与版本副本',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const facts: Fact[] = [];
    const manifestPath = join(scope.repoRoot, 'package.json');
    let manifest: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
      manifest = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      manifest = null;
    }

    if (!manifest) {
      facts.push({ command: `cat ${showPath(scope.root, manifestPath)}`, output: '读不到 package.json（或不是合法 JSON）：对外面这一节没法判——先确认范围根是不是那个包的根。', exitCode: 1 });
    } else {
      const entries = ['main', 'module', 'types', 'browser'].flatMap((key) => (typeof manifest[key] === 'string' ? [`${key}: ${manifest[key] as string}`] : []));
      const exported = exportStrings(manifest.exports);
      const files = Array.isArray(manifest.files) ? (manifest.files as unknown[]).filter((item): item is string => typeof item === 'string') : [];
      const missingFiles = files.filter((entry) => !existsSync(join(scope.repoRoot, entry)));
      facts.push({
        command: `读 ${showPath(scope.root, manifestPath)}：对外面（入口 / exports / files / 版本）`,
        output: [
          `name: ${String(manifest.name ?? '(没有)')}  version: ${String(manifest.version ?? '(没有)')}`,
          `入口：${entries.length ? entries.join('、') : '（没有 main/module/types）'}`,
          `exports：${exported.length ? exported.join('、') : '**没有 exports 字段 → 所有文件都是事实上的公开面**（别人可以 import 任何路径，改文件名就是破坏性变更）'}`,
          `发布内容 files：${files.length ? files.join('、') : '（没有 files 字段 → 默认发布全部，包括测试与产物）'}`,
          ...(missingFiles.length ? [`**files 里这些路径在磁盘上不存在**：${missingFiles.join('、')}（发出去的包里不会有）`] : []),
        ].join('\n'),
        exitCode: 0,
      });

      // 版本范围 vs 环境里实装的版本：ERESOLVE 那次事故的机械形状。
      const ranges: string[] = [];
      for (const field of ['peerDependencies', 'dependencies', 'devDependencies'] as const) {
        const deps = manifest[field];
        if (!deps || typeof deps !== 'object') continue;
        for (const [name, range] of Object.entries(deps as Record<string, unknown>)) {
          if (typeof range !== 'string') continue;
          const installedPath = join(scope.repoRoot, 'node_modules', name, 'package.json');
          let installed: string | undefined;
          try {
            installed = (JSON.parse(readFileSync(installedPath, 'utf8')) as { version?: string }).version;
          } catch {
            installed = undefined;
          }
          if (field === 'peerDependencies') {
            ranges.push(`${name}: 声明 ${range}${installed ? ` / 实装 ${installed} → ${rangeVerdict(range, installed)}` : ' / 环境里没装（解析由消费者负责）'}`);
          } else if (installed && rangeVerdict(range, installed).includes('**')) {
            ranges.push(`${name}: 声明 ${range} / 实装 ${installed} → ${rangeVerdict(range, installed)}`);
          }
        }
      }
      const engines = manifest.engines && typeof manifest.engines === 'object' ? JSON.stringify(manifest.engines) : '(没有 engines)';
      facts.push({
        command: '对一遍版本范围与实装版本（在环境里装不装得上：ERESOLVE 的形状）',
        output: [truncatedList(ranges, '（没有声明任何依赖范围）', MAX_LINES, (rest) => `…（还有 ${rest} 条未列出）`), '', `engines: ${engines}`, '判据是命令：`npm install --dry-run` 的非零退出与那段 ERESOLVE 文本——范围与实装冲突时，仓库自己的测试往往还是全绿的。'].join('\n'),
        exitCode: 0,
      });
    }

    // 公开导出面 + 协议定义点 + 弃用/版本副本（都按范围内的源码扫）。
    // 入口路径要**从产物映射回源码**（`main: lib/index.js` → `src/index.ts`）：判据复用 `entries.ts` 的 `sourceOf`。
    const entrySources = new Set(
      (manifest ? [manifest.main, manifest.module, manifest.types, ...exportStrings(manifest.exports)] : [])
        .filter((value): value is string => typeof value === 'string')
        .map((value) => sourceOf(value, scope.repoRoot)),
    );
    const exports: string[] = [];
    const schemas: string[] = [];
    const deprecated: string[] = [];
    const versions: string[] = [];
    for (const file of scope.files) {
      const shown = showPath(scope.root, file);
      if (SCHEMA_FILE.test(file)) schemas.push(`${shown}（格式定义文件）`);
      if (!source.read(file).ok) continue;
      const shape = source.code(file); // 注释与字面量内容都不算代码
      const literal = source.comments(file); // 字面量还在、注释已剥掉
      const raw = source.text(file); // 原文：弃用标记住在注释里
      if (!shape.trim() && !literal.trim()) continue;
      const lineOf = (index: number): number => source.lineOf(file, index);
      // 公开导出面：入口文件才数（`package.json` 的 main/exports 指向的那几个，映射回源码之后比绝对路径）。
      if (entrySources.has(file)) {
        for (const match of shape.matchAll(/^export\s+(?:default\s+)?(?:const|function|class|interface|type|enum|async function)\s+([A-Za-z_$][\w$]*)/gm)) {
          exports.push(`${shown}:${lineOf(match.index ?? 0)}: export ${match[1]}`);
        }
      }
      for (const match of shape.matchAll(SCHEMA_CODE)) schemas.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0]}`);
      for (const match of raw.matchAll(DEPRECATED)) deprecated.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[0]}`);
      for (const match of literal.matchAll(VERSION_CONST)) versions.push(`${shown}:${lineOf(match.index ?? 0)}: ${match[1]}`);
    }
    const unreadable = unreadableLines(source, scope.files, scope.root);
    const list = (items: string[], empty: string): string => truncatedList(items, empty, MAX_LINES, (rest) => `…（还有 ${rest} 条未列出；完整清单在证据里）`);
    facts.push({ command: '列公开导出面（入口文件的 export；跨版本 diff 的底稿）', output: list(exports, '（入口文件里没扫到 export——范围指对了吗？）'), exitCode: 0 });
    facts.push({ command: '列协议与序列化定义点（schema 文件与代码里的 schema 定义）', output: list(schemas, '（没有 schema/协议定义点）'), exitCode: 0 });
    facts.push({
      command: '列弃用标记与版本号副本（几个地方各写了一遍版本？）',
      output: [list([...deprecated, ...versions], '（没有弃用标记，也没有版本号常量）'), '', '判据：版本号在多处各写一遍时，**漂了就是"装上去的版本和你以为的不一样"**；弃用只写标记不写替代品 = 把问题留给下一个人。'].join('\n'),
      exitCode: 0,
    });
    if (unreadable.length) facts.push({ command: 'pro-tester:facts/contracts（读不了的文件）', output: unreadable.join('\n'), exitCode: 1 });
    return facts;
  },
};
