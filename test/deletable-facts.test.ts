/**
 * 「可删减」事实的端到端夹具：**一个真仓库的样子**（入口 + 活代码 + 四种可删减形态 + 假阳性对照）。
 *
 * 这个方向最贵的错法是**多报**：把活文件报成"没人用"，读的人就会去删活代码。所以夹具里每一条线索
 * 都配一个反例，断言里同时写"要报什么"和"不许报什么"：
 *
 * * 活文件（入口 import 到的）：不许出现在"走不到"里；
 * * **被 `scripts/` 里的脚本 import 的文件**：脚本是运行期入口（`analysis/entries.ts` 认它），也不许出现；
 * * 字符串里的 `'TODO'`：不算标记（这个仓库自己就把提示词当字符串存，误报会成片）；
 * * 两个实现者的接口：不算过度抽象。
 *
 * 另外三件事是这份事实的**诚实性**：抬头要写清"凭什么说它是入口"、结论要带上
 * "走不到 ≠ 可以删"的边界、以及"没人用的名字还在别处出现过"的命中要摆出来。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deletableFacts } from '../src/pro-tester/analysis/facts/deletable.js';
import type { FactScope } from '../src/pro-tester/analysis/types.js';

function repo(files: Record<string, string>): { root: string; path: (name: string) => string } {
  const root = mkdtempSync(join(tmpdir(), 'deletable-'));
  for (const [name, text] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return { root, path: (name) => join(root, name) };
}

/** 一份"有活有死"的仓库：入口 → 活代码；legacy 自成一圈；orphan 谁都不引用；only-tested 只有测试碰。 */
function fixture(): { root: string; path: (name: string) => string; scope: FactScope } {
  const made = repo({
    'package.json': JSON.stringify({ name: 'demo', main: 'lib/index.js', scripts: { build: 'node build.mjs' } }, null, 2),
    'build.mjs': "await build({ entryPoints: ['src/index.ts'], outfile: 'lib/index.js' });\n",
    'lib/index.js': '/* 打包产物 */\n',
    // 活代码：入口 import 到的两个文件
    'src/index.ts': ["import { liveFn } from './live.js';", "import { wrapOnly } from './one-ref.js';", '', 'export const start = () => liveFn() + wrapOnly();', ''].join('\n'),
    'src/live.ts': ["export const liveFn = () => 1;", 'export const selfOnly = () => 2;', 'export const usesSelf = selfOnly();', "export { wrapOnce } from './one-ref.js';", ''].join('\n'),
    // wrapOnce 全仓只有一处引用（转发形状）；wrapOnly 被引用了两次（不算"只有一处引用"）
    'src/one-ref.ts': ['export const wrapOnly = () => 5;', 'export const wrapOnce = () => 7;', ''].join('\n'),
    // 脚本入口 import 到的文件（看起来没人用，其实是活的）
    'scripts/task.mjs': "import { viaScript } from '../src/via-script.js';\nviaScript();\n",
    'src/via-script.ts': 'export const viaScript = () => 6;\n',
    // 自成一圈的两个文件：互相 import，外面没有任何入边
    'src/legacy/a.ts': ["import { helperB } from './b.js';", 'export const helperA = () => helperB();', ''].join('\n'),
    'src/legacy/b.ts': ["import { helperC } from './c.js';", 'export const helperB = () => helperC();', ''].join('\n'),
    'src/legacy/c.ts': ["import { helperA } from './a.js';", 'export const helperC = () => helperA();', ''].join('\n'),
    // 谁都不引用，但名字还出现在文档里（静态图外的引用可能）
    'src/orphan.ts': 'export const orphanHelper = () => 3;\n',
    'docs/notes.md': '# 说明\n\n历史模块 orphan 的说明见别处。\n',
    // 只被测试引用：真实运行期路径到不了，测试撑着
    'src/only-tested.ts': 'export const usedOnlyByTest = 4;\n',
    'test/only.test.ts': ["import test from 'node:test';", "import assert from 'node:assert/strict';", "import { usedOnlyByTest } from '../src/only-tested.js';", '', "test('只有测试用它', () => assert.equal(usedOnlyByTest, 4));", ''].join('\n'),
    // 抽象：一个实现者的要报，两个实现者的不许报
    'src/ports.ts': ['export interface SoloPort {}', 'export interface TwoPort {}', 'export interface DoubledPort {}', ''].join('\n'),
    'src/solo.ts': 'export class SoloImpl implements SoloPort {}\n',
    'src/twins.ts': ['export class TwoImplA implements TwoPort {}', 'export class TwoImplB implements TwoPort {}', ''].join('\n'),
    // 有测试替身的接口：接缝被真用过，不算过度抽象（反例）
    'test/double.test.ts': ["import test from 'node:test';", "import { DoubledPort } from '../src/ports.js';", '', 'class FakeDoubled implements DoubledPort {}', '', "test('替身', () => new FakeDoubled());", ''].join('\n'),
    // 残留痕迹
    'src/residue.ts': [
      '// TODO：等上游修好再删',
      '// const oldValue = computeOld();',
      "const prompt = 'TODO: 这是文案，不是标记';",
      '/**',
      ' * @deprecated 用新的 compute() 代替',
      ' */',
      'export const keep = prompt + onlyHere;',
      'export const onlyHere = 1;',
      '',
    ].join('\n'),
    'src/barrel.ts': "export * from './live.js';\nexport { liveFn as live } from './live.js';\n",
    'src/shell.ts': '// 搬到 src/next/ 去了\n\n',
  });
  const scope: FactScope = { root: made.root, repoRoot: made.root, files: ['src/residue.ts', 'src/barrel.ts', 'src/shell.ts'].map(made.path) };
  return { ...made, scope };
}

test('可删减事实：走不到的文件分"只被测试引用"与"谁都没引用"，自成一圈的簇要认出来，活文件一个都不许进', async () => {
  const { scope, root } = fixture();
  const facts = await deletableFacts.collect(scope);
  assert.equal(facts.length, 6, '六份事实：入口 / 走不到 / 名字在别处 / 引用面 / 单实现者 / 残留');

  const [entries, lost] = facts.map((fact) => fact.output);
  assert.match(entries!, /src\/index\.ts {2}← package\.json main/, '每个入口都要写清凭什么算入口（产物映射到源码）');
  assert.match(entries!, /scripts\/task\.mjs {2}← 惯例目录 scripts\//, '惯例目录也是入口来源');
  assert.doesNotMatch(entries!, /only\.test\.ts/, '测试不是运行期入口（它是另一条线）');

  assert.match(lost!, /只被测试引用.*1 个/s, '只被测试引用的一组');
  assert.match(lost!, /src\/only-tested\.ts/, '只被测试引用的文件要点名');
  assert.match(lost!, /自成一圈/, '互相 import、外面没有入边的那几个文件要标成"自成一圈"');
  assert.match(lost!, /簇（3 个文件[^\n]*自成一圈）[^\n]*src\/legacy\/a\.ts.*src\/legacy\/b\.ts.*src\/legacy\/c\.ts/, 'a→b→c→a 是同一个簇（自成一圈），三个文件列在一起');
  assert.match(lost!, /src\/orphan\.ts/, '谁都没引用的孤立文件要点名');
  assert.doesNotMatch(lost!, /src\/live\.ts|src\/index\.ts|src\/one-ref\.ts/, '活文件不许出现在"走不到"里');
  assert.doesNotMatch(lost!, /src\/via-script\.ts|scripts\/task\.mjs/, '被 scripts/ 里的脚本 import 的文件是活的（脚本是运行期入口）');
  assert.match(lost!, /走不到 ≠ 可以删/, '结论必须带上"走不到 ≠ 可以删"的边界');
});

test('可删减事实：导出符号的四类引用面与"只有一处引用"都要分得清，单实现者与两个实现者不许混', async () => {
  const { scope } = fixture();
  const facts = await deletableFacts.collect(scope);
  const refs = facts[3]!.output;
  for (const [kind, name] of [
    ['全仓没有任何引用', 'orphanHelper'],
    ['只被本文件引用', 'onlyHere'],
    ['只被测试引用', 'usedOnlyByTest'],
    ['只被走不到的文件引用', 'helperA'],
    ['只有一处引用', 'wrapOnce'],
  ] as const) {
    assert.match(refs, new RegExp(`${kind}[^\\n]*${name}`), `${name} 要归到「${kind}」`);
  }
  assert.equal(refs.split('\n').filter((line) => line.includes('wrapOnce')).length, 1, '声明与转发是同一条线索：只报声明那一行，不报两遍');
  assert.doesNotMatch(refs, /liveFn/, '被活代码引用的导出不算问题');
  assert.doesNotMatch(refs, /wrapOnly/, '被引用了两处的不算"只有一处引用"（判据要卡准，不然整类线索都会松）');
  assert.doesNotMatch(refs, /selfOnly/, '范围外的"只被本文件引用"不列（仓库级跑一遍那类会有几百条：每个内部用的 const/interface 都命中）');
  assert.doesNotMatch(refs, /viaScript/, '被脚本引用的导出不算问题');
  assert.doesNotMatch(refs, /\bstart\b/, '入口文件的公开导出（没别的文件引用）是它的工作方式，不列进清单');
  assert.match(facts[3]!.command, /范围内 \d+ 个 \/ 仓库共 \d+ 个导出/, '抬头要写清统计口径（范围内的 + 仓库共有的）');
  assert.match(facts[3]!.command, /入口文件的公开导出 \d+ 个没人引用属正常，未列出且不问/, '跳过了什么也要写在抬头里，别让人以为查过了');
  assert.match(facts[3]!.command, /范围外"只被本文件引用"的导出 \d+ 个也未列出/, '跳过的那类要在抬头里数出来（否则读的人以为全查过了）');

  const ports = facts[4]!.output;
  assert.match(ports, /SoloPort[^\n]*实现者只有 src\/solo\.ts:1/, '一个实现者的抽象要报，并指到那唯一的实现者');
  assert.match(ports, /测试里没有别的实现者/, '要问"这个接缝是给谁留的"：测试里没有替身才值得报');
  assert.doesNotMatch(ports, /TwoPort/, '两个实现者的接口不许报成过度抽象');
  assert.doesNotMatch(ports, /DoubledPort/, '测试里有替身的接口不算过度抽象（接缝被真用过）');
});

test('可删减事实：名字在别处出现过要摆出来（那是"走不到"结论作废的闸），残留痕迹只在注释面上认', async () => {
  const { scope } = fixture();
  const facts = await deletableFacts.collect(scope);

  const elsewhere = facts[2]!.output;
  assert.match(elsewhere, /orphan.*docs\/notes\.md:3/s, '名字出现在文档里要带行号摆出来');
  assert.match(elsewhere, /静态图外的引用可能/, '命中要给读的人一句"这意味着什么"');

  const residue = facts[5]!.output;
  assert.match(residue, /src\/residue\.ts:1 TODO/, '注释里的标记要带行号与原行');
  assert.match(residue, /src\/residue\.ts:2[^\n]*被注释掉的代码/, '被注释掉的代码要单独标出来');
  assert.match(residue, /src\/residue\.ts:5 @deprecated/, '块注释里的标记也要看得见');
  assert.doesNotMatch(residue, /这是文案/, "字符串里的 'TODO' 不是标记（这个仓库自己就把提示词当字符串存）");
  assert.match(residue, /src\/barrel\.ts → \.\/live\.js/, '纯转发文件要写出转发目标');
  assert.match(residue, /src\/shell\.ts（\d+ 行，代码里一个标识符都没有）/, '只剩注释的空壳要看得见');
  assert.match(residue, /［本次范围内］/, '范围内的文件要标出来（范围外的是顺带看见的）');
});
