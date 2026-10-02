/**
 * 事实：**测试面**。三样现场：
 *
 * 1. 测试清单（文件、用例数、断言数）——"断言数 ≈ 0"的测试是最贵的假覆盖；
 * 2. 零断言的测试文件；
 * 3. **没有任何测试引用过的源文件**——这是"真实路径可能完全没覆盖"的第一手线索，
 *    但它不是结论：入口/工具/配置本来就没人测，策略 skill 会告诉模型怎么筛。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isSourceFile, listFilesUnder, showPath } from '../fs.js';
import type { Fact, FactProvider } from '../types.js';

const TEST_PATH = /(^|[\\/])(test|tests|__tests__|spec)[\\/]|\.(test|spec)\.[^.]+$/;
const MAX_LINES = 60;

function importSpecifiers(text: string): string[] {
  const specs = new Set<string>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const sideEffect = /^import\s*['"]([^'"]+)['"]/.exec(trimmed);
    const from = /^(?:import|export)\s+(?:type\s+)?[^'"]*\sfrom\s+['"]([^'"]+)['"]/.exec(trimmed);
    const spec = sideEffect?.[1] ?? from?.[1];
    if (spec) specs.add(spec);
  }
  // 动态 import 也算：测试常为了"先设环境变量再加载模块"而用 `await import(...)`，
  // 只看静态 import 会把被覆盖的源文件误报成"没有测试引用"。
  for (const match of text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.add(match[1]!);
  return [...specs];
}

function resolveModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  return [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')].find((candidate) => existsSync(candidate)) ?? null;
}

export const testFacts: FactProvider = {
  id: 'tests',
  label: '测试面：测试清单、断言数、没有任何测试引用的源文件',
  async collect(scope) {
    const all = listFilesUnder(scope.repoRoot);
    const testFiles = all.filter((file) => TEST_PATH.test(file));
    const suite = testFiles.map((file) => {
      const text = readFileSync(file, 'utf8');
      const cases = (text.match(/\b(?:test|it)\(/g) ?? []).length;
      const asserts = (text.match(/\bassert(?:\.\w+)?\(|\bexpect\(/g) ?? []).length;
      return { file, cases, asserts };
    });

    const referenced = new Set<string>();
    for (const { file } of suite) {
      for (const specifier of importSpecifiers(readFileSync(file, 'utf8'))) {
        const target = resolveModule(file, specifier);
        if (target) referenced.add(target);
      }
    }
    const sources = (scope.files.length ? scope.files : all.filter(isSourceFile)).filter((file) => !TEST_PATH.test(file));
    const uncovered = sources.filter((file) => !referenced.has(file)).slice(0, MAX_LINES);

    return [
      {
        command: 'pro-tester:facts/tests（测试清单：文件 / 用例数 / 断言数）',
        output: suite.length ? suite.map(({ file, cases, asserts }) => `${showPath(scope.repoRoot, file)}: ${cases} 个用例 / ${asserts} 处断言`).join('\n') : '（没有找到测试文件）',
        exitCode: 0,
      },
      {
        command: 'pro-tester:facts/tests（零断言的测试文件）',
        output: suite.filter(({ asserts }) => asserts === 0).map(({ file, cases }) => `${showPath(scope.repoRoot, file)}: ${cases} 个用例但 0 处断言`).join('\n') || '没有零断言的测试文件',
        exitCode: 0,
      },
      {
        command: `pro-tester:facts/tests（没有任何测试 import 的源文件${uncovered.length >= MAX_LINES ? `，只列前 ${MAX_LINES} 个` : ''}）`,
        output: uncovered.length ? uncovered.map((file) => showPath(scope.root, file)).join('\n') : '范围内每个源文件都被测试引用过（或范围里没有源文件）',
        exitCode: 0,
      },
    ];
  },
};
