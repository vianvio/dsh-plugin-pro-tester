/**
 * analysis 层单测：**客观事实**是怎么采出来的。
 *
 * 这层的价值全在"事实是客观的"：命令要能复算、输出要能引用、失败要如实留下。
 * 所以测试喂真文件、跑真命令，断言事实里的数字与文字——而不是断言"函数被调用过"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeAnalysisFixture } from './helpers/analysis-fixture.js';
import { collectFacts, renderFacts } from '../src/pro-tester/analysis/collect.js';
import { depsFacts } from '../src/pro-tester/analysis/facts/deps.js';
import { duplicateFacts } from '../src/pro-tester/analysis/facts/duplicates.js';
import { sizeFacts } from '../src/pro-tester/analysis/facts/size.js';
import { testFacts } from '../src/pro-tester/analysis/facts/tests.js';
import { FACT_PROVIDERS, STRATEGIES, strategyById, strategyList } from '../src/pro-tester/analysis/registry.js';
import { scopesOfRun } from '../src/pro-tester/analysis/scope.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { FINDING_KINDS } from '../src/pro-tester/domain/types.js';
import { listFilesUnder } from '../src/pro-tester/analysis/fs.js';

const fixture = makeAnalysisFixture();
const scope = { root: fixture.srcDir, repoRoot: fixture.root, files: listFilesUnder(fixture.srcDir) };
const textOf = (facts: { command: string; output: string }[]) => facts.map((fact) => `${fact.command}\n${fact.output}`).join('\n');

test('scope：paths 展开成文件、repoRoot 从 package.json 认出来', async () => {
  const run = createRun('范围', { paths: [fixture.srcDir] });
  const scopes = scopesOfRun(run);
  assert.equal(scopes.length, 1);
  assert.equal(scopes[0]!.root, fixture.srcDir);
  assert.equal(scopes[0]!.repoRoot, fixture.root, '仓库根要能找到，否则测试清单看不全');
  assert.ok(scopes[0]!.files.includes(fixture.a));
  assert.ok(!scopes[0]!.files.some((file) => file.includes('/test/')), 'paths 只给了 src，测试目录不该被算进来');
});

test('size 事实：真跑 wc -l，行数与顶层声明数都在', async () => {
  const text = textOf(await sizeFacts.collect(scope));
  assert.match(text, /wc -l .*a\.ts/);
  assert.match(text, /copy-of-orphan\.ts/);
  assert.match(text, /顶层声明计数/);
  assert.match(text, /a\.ts: 2/, 'a.ts 有两个顶层声明（a、useB）');
});

test('deps 事实：边、环、目录汇总都在', async () => {
  const text = textOf(await depsFacts.collect(scope));
  assert.match(text, /a\.ts → b\.ts/);
  assert.match(text, /b\.ts → a\.ts/);
  assert.match(text, /a\.ts → b\.ts → a\.ts/, '互相 import 就是一个环，要报出来');
  assert.match(text, /目录之间的边/);
});

test('duplicates 事实：同键映射（按块）、重名导出、相同文件都找得出来', async () => {
  const facts = await duplicateFacts.collect(scope);
  const text = textOf(facts);
  const maps = facts[1]!.output;
  assert.match(maps, /maps-one\.ts:\d+/, '映射块要带行号（可复算）');
  assert.match(maps, /maps-two\.ts:\d+/);
  assert.match(maps, /\[architecture, bug, duplication, risk\]/, '分叉的那两张类别表必须成组——工具按块分组就是为了它');
  assert.match(maps, /single-one\.ts:\d+[\s\S]*single-two\.ts:\d+/, '写在一行里的映射同样成块');
  assert.match(text, /LABELS/, '重名导出要报出来');
  assert.match(text, /copy-of-orphan\.ts[\s\S]*orphan\.ts|orphan\.ts[\s\S]*copy-of-orphan\.ts/, '内容相同的文件要成组');
});

test('tests 事实：测试清单、零断言、没有任何测试引用的源文件（动态 import 也算引用）', async () => {
  const facts = await testFacts.collect(scope);
  const suite = facts[0]!.output;
  const zeroAssert = facts[1]!.output;
  const uncovered = facts[2]!.output;
  assert.match(suite, /a\.test\.ts: 1 个用例 \/ 1 处断言/);
  assert.match(suite, /empty\.test\.ts: 1 个用例 \/ 0 处断言/);
  assert.match(zeroAssert, /empty\.test\.ts: 1 个用例但 0 处断言/);
  assert.doesNotMatch(uncovered, /(^|\n)a\.ts(\n|$)/, '用 await import() 覆盖的源文件不能被误报成没测试');
  assert.match(uncovered, /(^|\n)orphan\.ts(\n|$)/, '没有测试引用的源文件要列出来（它是线索，不是结论）');
});

test('策略注册表：每个方向的方法论与事实提供方都对得上', () => {
  const ids = strategyList().map((strategy) => strategy.id);
  assert.deepEqual(ids, ['architecture', 'duplication', 'test-gap', 'implementation']);
  for (const strategy of strategyList()) {
    assert.ok(strategy.label && strategy.whenToUse && strategy.skill.length > 40, `${strategy.id} 的方法论不能是空的`);
    assert.ok(strategy.kinds.every((kind) => (FINDING_KINDS as readonly string[]).includes(kind)), `${strategy.id} 的 kinds 都必须是合法类别`);
    for (const fact of strategy.facts) assert.ok(FACT_PROVIDERS[fact.id], `${strategy.id} 引用了不存在的事实提供方 ${fact.id}`);
  }
  assert.equal(strategyById('architecture')?.facts.length, 2, '架构方向：规模 + 依赖');
  assert.equal(strategyById('implementation')?.facts.length, 0, '实现错误没有现成事实——要探针自己跑出来');
  assert.equal(strategyById('nope'), undefined);
});

test('collect + render：事实按策略采集，渲染成提示词里的一块', async () => {
  const strategy = strategyById('duplication')!;
  const { facts, failed } = await collectFacts(strategy, [scope]);
  assert.equal(failed.length, 0);
  assert.ok(facts.length >= 3);
  const rendered = renderFacts(facts);
  assert.match(rendered, /宿主|pro-tester:facts\/duplicates/);
  assert.ok(rendered.length < 7000, '提示词里的这块要有上限');
});
