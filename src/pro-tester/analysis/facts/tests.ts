/**
 * 事实：**测试面**。三样现场：
 *
 * 1. 测试清单（文件、用例数、断言数）——"断言数 ≈ 0"的测试是最贵的假覆盖；
 * 2. 零断言的测试文件；
 * 3. **没有任何测试引用过的源文件**（直接或间接）——这是"真实路径可能完全没覆盖"的第一手线索，
 *    但它不是结论：入口/工具/配置本来就没人测，策略 skill 会告诉模型怎么筛。
 *
 * 三处判据都被真事故事后修过（误报比没有更贵，探针会照着一份错的清单干活）：
 *
 * * `TEST_PATH` 曾把**目录名**当测试：`test/helpers/*.ts` 是测试辅助代码（fixtures），却报出 5 条"零断言的测试文件"，
 *   5 条全是误报。现在**有没有用例调用**才算测试文件；
 * * 用例数曾用 `\b(?:test|it)\(`，于是 `regex.test(` 被数成用例（声称 106 条、实际 92 条）。
 *   现在要求前面不是 `.` 或标识符字符；
 * * 第 3 条曾只看测试文件的**直接** import：49 条里 35 条其实被测试跑过（71% 误报）。
 *   现在沿依赖图走到闭合——测试 import 的文件再 import 的文件，也算被测试引用过。
 * * 用例数与断言数曾直接在**原文**上数：这个插件自己把测试夹具当字符串存（`tester_plan` 的 `code` 字段），
 *   于是每个夹具都在往这份事实里灌 `test(`/`assert(` 文本（全仓多报 11 条用例，真跑 187 vs 176）。
 *   现在只在 `codeMask`（注释 + 字符串/模板内容都剥掉）上数。
 * * 第 3 条曾完全不含"经构建产物被真跑过"的来源：`test/e2e-host-apply.test.ts` 加载的是 `lib/index.js`，
 *   它的全部输入（`host/install.ts`、`host/diagnostics.ts`……）都被真跑过，却被列成"没有任何测试引用过"
 *   （16 条线索里 7 条是假线索）。现在读 `build.mjs` 的 entryPoints，测试里加载了哪个产物，
 *   就把它入口可达的源码算作被引用——事实文案里也写清用的是这个方法。
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isSourceFile, isTestPath, listFilesUnder, showPath } from '../fs.js';
import { createSourceAccess, type SourceAccess } from '../imports.js';
import { unreadableLines } from '../report.js';
import type { Fact, FactProvider } from '../types.js';

const MAX_LINES = 60;

/** 一个用例调用：`test(`/`it(`（含 `.only/.skip/.todo`）；**排除 `regex.test(`** 这种成员访问。 */
const CASE_CALL = /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|todo))?\s*\(/g;
/** 一处断言：`assert(` / `assert.equal(` / `expect(`。 */
const ASSERT_CALL = /(?<![.\w$])(?:assert(?:\.[\w$]+)?|expect)\s*\(/g;

const countOf = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;

/** 构建产物 → 它的源码入口（从 `build.mjs` 的 entryPoints/outfile 读）。 */
interface BundleEntry {
  /** 产物路径（相对仓库根，如 `lib/index.js`）。 */
  output: string;
  /** 入口源码（绝对路径，如 `<repo>/src/index.ts`）。 */
  source: string;
}

/**
 * 读 `build.mjs` 的 entryPoints：`{ entryPoints: ['src/index.ts'], outfile: 'lib/index.js' }`。
 *
 * 这是"测试加载了产物"这条边的依据：测试文件里出现产物路径，就说明它真的加载了那份 bundle，
 * 入口可达的全部源码都算被测试跑过。读不了 / 解析不出来时不猜——返回空，事实文案照实说。
 */
function bundleEntries(repoRoot: string, source: SourceAccess): BundleEntry[] {
  const entries: BundleEntry[] = [];
  const build = source.read(join(repoRoot, 'build.mjs'));
  if (build.ok) {
    const block = /entryPoints:\s*\[([^\]]*)\][\s\S]*?outfile:\s*['"]([^'"]+)['"]/g;
    for (const match of build.text.matchAll(block)) {
      const output = match[2]!;
      for (const raw of match[1]!.matchAll(/['"]([^'"]+)['"]/g)) {
        const entry = resolve(repoRoot, raw[1]!);
        if (existsSync(entry)) entries.push({ output, source: entry });
      }
    }
  }
  // 兜底：`build.mjs` 读不了时按 package.json 的 main 认产物，再按命名约定找入口。
  if (!entries.length) {
    const pkg = source.read(join(repoRoot, 'package.json'));
    if (pkg.ok) {
      try {
        const parsed = JSON.parse(pkg.text) as { main?: string; exports?: Record<string, string> };
        const outputs = [parsed.main, ...Object.values(parsed.exports ?? {})].filter((value): value is string => typeof value === 'string');
        for (const output of outputs) {
          const convention = resolve(repoRoot, output.replace(/^\.\//, '').replace(/^lib\//, 'src/').replace(/\.js$/, ''));
          for (const candidate of [`${convention}.ts`, `${convention}.tsx`]) if (existsSync(candidate)) entries.push({ output: output.replace(/^\.\//, ''), source: candidate });
        }
      } catch {
        // package.json 不是合法 JSON：没有产物入口，不猜。
      }
    }
  }
  return entries;
}

export const testFacts: FactProvider = {
  id: 'tests',
  label: '测试面：测试清单、断言数、没有任何测试引用的源文件（含间接与构建产物入口）',
  async collect(scope, source: SourceAccess = createSourceAccess()) {
    const all = listFilesUnder(scope.repoRoot);
    // 依赖图读的是**同一份实现**（analysis/imports.ts）：测试引用与依赖边不该有两套解析规则。
    const importsOf = (file: string): string[] => source.relativeDeps(file);

    const testDir = all.filter((file) => isTestPath(file));
    // **有用例调用才算测试文件**：`test/helpers/*` 是测试辅助代码（fixtures），把它们算进来就会报一串"零断言的测试文件"。
    // 用例数/断言数只在 `codeMask` 上数：字符串夹具与注释里的 `test(`/`assert(` 不是用例。
    const suite = testDir
      .map((file) => {
        const text = source.code(file);
        return { file, cases: countOf(text, CASE_CALL), asserts: countOf(text, ASSERT_CALL) };
      })
      .filter((entry) => entry.cases > 0);

    // 被测试引用过的源文件：从测试目录里的**所有**文件出发（辅助代码也参与执行），沿依赖图走到闭合。
    const reachable = new Set<string>();
    const queue = testDir.flatMap(importsOf);
    // 测试加载了构建产物（`lib/index.js` / `lib/client.js` / package main）时，它的入口可达的源码
    // 也被真跑过：把入口加进队列，与测试文件的 import 图同一套 BFS。
    const loaded: BundleEntry[] = [];
    for (const entry of bundleEntries(scope.repoRoot, source)) {
      const loadedByTest = testDir.some((file) => {
        const text = source.read(file);
        return text.ok && text.text.includes(entry.output);
      });
      if (loadedByTest) {
        loaded.push(entry);
        queue.push(entry.source);
      }
    }
    while (queue.length) {
      const file = queue.pop()!;
      if (reachable.has(file)) continue;
      reachable.add(file);
      queue.push(...importsOf(file));
    }
    const sources = (scope.files.length ? scope.files : all.filter(isSourceFile)).filter((file) => !isTestPath(file));
    const uncovered = sources.filter((file) => !reachable.has(file)).slice(0, MAX_LINES);

    const unreadableTests = unreadableLines(source, testDir, scope.repoRoot);
    const unreadableSources = unreadableLines(source, sources, scope.root);
    const method = loaded.length
      ? `按源码 import 图 + 构建产物入口：测试里加载了 ${loaded.map((entry) => entry.output).join('、')}，它入口（${[...new Set(loaded.map((entry) => showPath(scope.repoRoot, entry.source)))].join('、')}）可达的源码也算被引用`
      : '按源码 import 图；没有发现测试加载构建产物（构建入口的可达性不在本份事实里）';

    return [
      {
        command: 'pro-tester:facts/tests（测试清单：文件 / 用例数 / 断言数；只在代码上数，字符串夹具与注释不算）',
        output: [
          suite.length ? suite.map(({ file, cases, asserts }) => `${showPath(scope.repoRoot, file)}: ${cases} 个用例 / ${asserts} 处断言`).join('\n') : '（没有找到有用例的测试文件）',
          ...(unreadableTests.length ? ['', ...unreadableTests] : []),
        ].join('\n'),
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/tests（零断言的测试文件）',
        output: suite.filter(({ asserts }) => asserts === 0).map(({ file, cases }) => `${showPath(scope.repoRoot, file)}: ${cases} 个用例但 0 处断言`).join('\n') || '没有零断言的测试文件',
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/tests（没有任何测试引用过的源文件${uncovered.length >= MAX_LINES ? `，只列前 ${MAX_LINES} 个` : ''}；${method}）`,
        output: [
          uncovered.length ? uncovered.map((file) => showPath(scope.root, file)).join('\n') : '范围内每个源文件都被测试引用过（或范围里没有源文件）',
          ...(unreadableSources.length ? ['', ...unreadableSources] : []),
        ].join('\n'),
        exitCode: 0,
      },
    ];
  },
};
