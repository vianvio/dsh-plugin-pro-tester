/**
 * 事实层：**非 JS/TS 仓库**（Python）也要看得见测试。
 *
 * 真事故（复现于 fate-python，Python + unittest）：
 *
 * * 文件分类层（`fs.ts` 的 `SOURCE_FILE`、`TEST_PATH`）早就把 `.py` 当源文件、把 `tests/` 当测试目录，
 *   但语言层只认 JS/TS 的 `from '…'`、`test(`、`assert(`；
 * * 于是事实第 1 条报 **"（没有找到有用例的测试文件）"**，第 2 条报 **"没有零断言的测试文件"** ——
 *   两条同时为空是自相矛盾的：没有测试文件时，后者只能是 vacuous true。当时仓库实有 27 个测试文件、
 *   415 个用例、817 处 `self.assert*`，`pytest` 全绿；
 * * 依赖图同时是**零条边**，于是第 3 条把**每一个** Python 源文件都列成"没有任何测试引用过"
 *   （140/140，假线索成堆）—— 探针会照着一份错的清单干活。
 *
 * 这里用真 fixture 目录（不是 mock）钉住三件事，并保证 JS/TS 侧一条都没动。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testFacts } from '../src/pro-tester/analysis/facts/tests.js';
import { specifiersIn, countCases, countAsserts } from '../src/pro-tester/analysis/tokenize.js';
import { resolveModule } from '../src/pro-tester/analysis/reads.js';

/** 一个最小的 Python 项目：`tests/test_thing.py` → `pkg/thing.py` → `pkg/deep/mod.py`。 */
function pythonFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'facts-python-'));
  mkdirSync(join(root, '.git'));
  mkdirSync(join(root, 'pkg', 'deep'), { recursive: true });
  mkdirSync(join(root, 'tests'));
  writeFileSync(join(root, 'pkg', 'silent.py'), 'def noop():\n    return None\n');
  writeFileSync(join(root, 'pkg', '__init__.py'), 'from pkg.thing import run\n');
  writeFileSync(join(root, 'pkg', 'thing.py'), 'from pkg.deep.mod import helper\n\ndef run():\n    return helper()\n');
  writeFileSync(join(root, 'pkg', 'deep', '__init__.py'), '');
  writeFileSync(join(root, 'pkg', 'deep', 'mod.py'), 'def helper():\n    return 1\n');
  writeFileSync(join(root, 'pkg', 'untouched.py'), 'def lonely():\n    return 0\n');
  writeFileSync(join(root, 'tests', 'test_thing.py'), [
    'import unittest',
    'from pkg.thing import run',
    '',
    'class TestRun(unittest.TestCase):',
    '    def test_runs(self):',
    '        self.assertEqual(run(), 1)',
    '        assert run() == 1',
    '        with self.assertRaises(ValueError):',
    '            raise ValueError',
    '',
    '',
  ].join('\n'));
  // 一个有用例但**一条断言都没有**的文件：第 2 条事实就是给它报的。
  writeFileSync(join(root, 'tests', 'test_silent.py'), [
    'import unittest',
    '',
    'class TestSilent(unittest.TestCase):',
    '    def test_smoke(self):',
    '        pass',
    '',
  ].join('\n'));
  return root;
}

test('Python：用例与断言按 Python 形状数得出来（unittest 方法 / assert 语句 / assertRaises）', () => {
  const code = [
    'import unittest',
    'class TestX(unittest.TestCase):',
    '    def test_a(self):',
    '        self.assertEqual(1, 1)',
    '        assert 1 == 1',
    '        with self.assertRaises(ValueError):',
    '            raise ValueError',
    '',
  ].join('\n');
  assert.equal(countCases(code), 1, '`def test_a(` 是一个用例');
  assert.equal(countAsserts(code), 3, 'assertEqual + assert 语句 + assertRaises');
});

test('Python：`self.assert*` 不会与 JS 的 `assert(` 重复计数（每条恰好一次）', () => {
  // 判据是"每条断言恰好被数一次"，不是"总数大于 0"——重复计数的症状是数字翻倍，
  // 那会让"断言数"这条事实直接失真。
  for (const line of [
    '        self.assertEqual(a, b)',      // 前面是 `.` → JS 那条被 lookbehind 挡住
    '        cls.assertIn(a, b)',
    '        assert x',                    // Python 语句
    '        assert(y)',                   // `assert(` → JS 那条收走
    '        assert (y)',                  // 带空格的调用，Python 那条用 (?!\() 让开
    '        with pytest.raises(ValueError):',
    '        np.testing.assert_allclose(a, b)',
  ]) {
    assert.equal(countAsserts(line + '\n'), 1, `这一行应恰好算 1 处断言：${line.trim()}`);
  }
});

test('Python：说明符要从 `from a.b import c` / `import a.b as c` / `import a, b` 里取出来', () => {
  const text = [
    'from pkg.thing import run',
    'from .mod import helper',
    'from ..pkg.deep import helper as h',
    'import os, sys',
    'import pkg.deep.mod as m',
    '',
  ].join('\n');
  const found = specifiersIn(text).sort();
  assert.deepEqual(found, ['.mod', '..pkg.deep', 'os', 'pkg.deep.mod', 'pkg.thing', 'sys'].sort());
});

test('Python：绝对 import 逐级向上到项目根解析成真文件，系统包不硬凑', () => {
  const root = pythonFixture();
  const testFile = join(root, 'tests', 'test_thing.py');
  assert.equal(resolveModule(testFile, 'pkg.thing'), join(root, 'pkg', 'thing.py'));
  assert.equal(resolveModule(testFile, 'pkg.deep.mod'), join(root, 'pkg', 'deep', 'mod.py'));
  assert.equal(resolveModule(testFile, 'os'), null, '标准库不在仓库里，不许硬凑一个路径出来');
  assert.equal(resolveModule(testFile, 'pkg.missing'), null);
});

test('Python 仓库：三条事实都不再是空的（用例清单 / 零断言 / 引用图）', async () => {
  const root = pythonFixture();
  const facts = await testFacts.collect({ root, repoRoot: root, files: [] });
  const suite = facts[0]!.output;
  const zero = facts[1]!.output;
  const uncovered = facts[2]!.output;

  assert.match(suite, /tests\/test_thing\.py: 1 个用例 \/ 3 处断言/,
    '一个 `def test_` 方法；断言 3 处（assertEqual + assert 语句 + assertRaises）');
  assert.doesNotMatch(suite, /没有找到有用例的测试文件/, '这一条正是真事故的原文');

  assert.doesNotMatch(zero, /test_thing\.py/, '这个文件有 3 处断言，不是零断言文件');
  assert.match(zero, /tests\/test_silent\.py: 1 个用例但 0 处断言/,
    '有用例、零断言的 Python 文件必须报出来（"零断言"这条判断不再 vacuous）');
  assert.doesNotMatch(zero, /没有零断言的测试文件/, 'Python 侧现在有真结论，不是兜底那句话');

  assert.doesNotMatch(uncovered, /pkg\/thing\.py/, '测试 import 了它');
  assert.doesNotMatch(uncovered, /pkg\/deep\/mod\.py/, '经 `pkg.thing` 间接到达，也算被引用');
  assert.match(uncovered, /pkg\/untouched\.py/, '没人引用的文件要如实列出来');
  assert.match(uncovered, /pkg\/silent\.py/, '只被零断言测试无关的文件同样如实列出来');
});
