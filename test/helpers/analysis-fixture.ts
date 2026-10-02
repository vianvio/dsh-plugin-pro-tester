/**
 * 事实工具的测试夹具：一个小而全的仓库。
 *
 * 每个文件对应一种"事实信号"：
 * * `a.ts` ↔ `b.ts` 互相 import —— 一个环；
 * * `maps-one.ts` / `maps-two.ts` —— 键相同、值已分叉的映射，并且重名导出 `LABELS`；
 * * `orphan.ts` 与 `copy-of-orphan.ts` —— 内容完全相同、且没有任何测试引用；
 * * `test/a.test.ts` 有断言；`test/empty.test.ts` 有用例、零断言。
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface AnalysisFixture {
  root: string;
  srcDir: string;
  a: string;
  b: string;
  mapOne: string;
  mapTwo: string;
  orphan: string;
  copy: string;
}

const write = (path: string, content: string) => writeFileSync(path, content);

export function makeAnalysisFixture(): AnalysisFixture {
  const root = mkdtempSync(join(tmpdir(), 'pt-analysis-'));
  const srcDir = join(root, 'src');
  const testDir = join(root, 'test');
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(testDir, { recursive: true });
  // findRepoRoot 靠 package.json 认仓库根：事实工具里的"测试清单"要能扫到 ../test。
  write(join(root, 'package.json'), '{ "name": "fixture" }\n');

  const a = join(srcDir, 'a.ts');
  const b = join(srcDir, 'b.ts');
  const mapOne = join(srcDir, 'maps-one.ts');
  const mapTwo = join(srcDir, 'maps-two.ts');
  const orphan = join(srcDir, 'orphan.ts');
  const copy = join(srcDir, 'copy-of-orphan.ts');

  write(a, "import { b } from './b.js';\nexport const a = 1;\nexport function useB() {\n  return b;\n}\n");
  write(b, "import { a } from './a.js';\nexport const b = 2;\nexport function useA() {\n  return a;\n}\nexport const helper = () => a + b;\n");
  write(mapOne, "export const LABELS = {\n  bug: '实现错误',\n  architecture: '架构：抽象分层',\n  duplication: '重复代码',\n  risk: '风险',\n};\n");
  // 同一文件里还有第二张表：验证"按块分组"而不是"按文件取集合"。
  write(mapTwo, "export const LABELS = {\n  bug: '实现错误',\n  architecture: '架构·分层',\n  duplication: '重复代码',\n  risk: '风险',\n};\nexport const OTHER = {\n  alpha: 'a',\n  beta: 'b',\n  gamma: 'c',\n  delta: 'd',\n};\n");
  // 写在一行里的映射同样成块。
  write(join(srcDir, 'single-one.ts'), "export const KEYS = { one: '1', two: '2', three: '3', four: '4' };\n");
  write(join(srcDir, 'single-two.ts'), "export const KEYS = { one: '1', two: '2', three: '3', four: '5' };\n");
  write(orphan, 'export function nobodyUsesThis() {\n  return 1;\n}\n');
  write(copy, 'export function nobodyUsesThis() {\n  return 1;\n}\n');
  write(join(testDir, 'a.test.ts'), "import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('a', async () => {\n  const { a } = await import('../src/a.js');\n  assert.equal(a, 1);\n});\n");
  write(join(testDir, 'empty.test.ts'), "import test from 'node:test';\ntest('empty', () => {});\n");

  return { root, srcDir, a, b, mapOne, mapTwo, orphan, copy };
}
