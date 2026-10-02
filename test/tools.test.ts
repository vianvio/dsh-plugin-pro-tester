/**
 * 工具层单测：八个工具的契约、两种入口、记录纪律、方案与报告、分派的降级路径。
 *
 * 工具是**模型唯一看得见的接口**，所以这里断言的是返回值（模型读到的 JSON），不是内部实现。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { scratchPath } from './helpers/scratch.js';
import { fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { makeRepo } from './helpers/git-repo.js';
import { makeAnalysisFixture } from './helpers/analysis-fixture.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { goodTesterTools, TOOL_NAMES } from '../src/pro-tester/tools/index.js';
import type { SubagentSeam } from '../src/pro-tester/dispatch/seam.js';

/** 工具运行上下文：`agent` 与 `signal` 是分派真正用到的两项。 */
const execCtx = () => ({ agent: {}, signal: new AbortController().signal }) as never;

function harness(subagents?: SubagentSeam) {
  const store = new RunStore(scratchPath(`tools-${Math.random().toString(36).slice(2)}.json`));
  const tools = new Map(goodTesterTools({ store, subagents: () => subagents, log: () => undefined }).map((tool) => [tool.name, tool]));
  const call = async (name: string, args: unknown = {}): Promise<string> => String(await tools.get(name)!.execute(args, execCtx()));
  return { store, tools, call };
}

test('工具的名字与清单是契约（模型按名字调）', () => {
  const { tools } = harness();
  assert.deepEqual([...tools.keys()], [...TOOL_NAMES]);
  assert.deepEqual([...tools.keys()].sort(), ['tester_dispatch', 'tester_finding', 'tester_plan', 'tester_report', 'tester_run', 'tester_status', 'tester_strategies', 'tester_targets']);
});

test('tester_run 接受方向意图：这次要跑哪些方向写进 run', async () => {
  const { store, call } = harness();
  const created = JSON.parse(await call('tester_run', { title: '收窄', paths: ['.'], strategies: ['architecture', 'test-gap'] })) as { mode: string };
  assert.equal(created.mode, 'describe');
  assert.deepEqual(store.current()!.scope.strategies, ['architecture', 'test-gap']);
});

test('tester_strategies：不同方向 = 不同的 skill + 事实组合', async () => {
  const { call } = harness();
  const listed = JSON.parse(await call('tester_strategies')) as { strategies: { id: string; whenToUse: string; facts: { id: string }[] }[]; howto: string };
  assert.deepEqual(listed.strategies.map((strategy) => strategy.id), ['architecture', 'duplication', 'test-gap', 'implementation']);
  assert.deepEqual(listed.strategies.find((strategy) => strategy.id === 'architecture')?.facts.map((fact) => fact.id), ['size', 'deps']);
  assert.ok(listed.strategies.every((strategy) => strategy.whenToUse.length > 0), '每个方向都要说清什么时候用它');
  assert.match(listed.howto, /tester_dispatch/);
});

test('tester_dispatch 按 strategies 一键并行：事实先归档，再派探针', async () => {
  const fixture = makeAnalysisFixture();
  const fake = fakeSubagents(() => ({ structured: findingsPayload('策略探针') }));
  const { store, call } = harness(fake.seam);
  await call('tester_run', { title: '按方向测', paths: [fixture.srcDir] });
  const result = JSON.parse(await call('tester_dispatch', { strategies: ['duplication'], wait: true })) as { started: { strategy?: string }[] };
  assert.equal(result.started.length, 1);
  assert.equal(result.started[0]!.strategy, 'duplication');
  assert.ok(store.current()!.evidence.some((item) => item.source === 'facts:duplication'), '事实要作为证据进 run');
  assert.match(fake.prompts[0] ?? '', /你的分析策略：重复代码/);
});

test('tester_run：已有 run 不悄悄冲掉；reset 才重开；两种入口写对 mode', async () => {
  const { call } = harness();
  const described = JSON.parse(await call('tester_run', { description: '换座席时的上下文交接' }));
  assert.equal(described.mode, 'describe');
  assert.equal(described.scope, '换座席时的上下文交接');

  // 第二次不带 reset：返回现有 run 的信息，而不是另开一个。
  const again = JSON.parse(await call('tester_run', { title: '再来一次' }));
  assert.ok(again.existing, '已有 run 时要如实返回它');
  assert.equal(again.title, undefined);

  const reset = JSON.parse(await call('tester_run', { title: '重开', reset: true }));
  assert.equal(reset.mode, 'describe');
  assert.equal(reset.title, '重开');
});

test('tester_run 按提交记录：范围被展开成具体提交与文件', async () => {
  const repo = makeRepo();
  repo.write('x.txt', 'x\n');
  repo.commit('被选中的那次提交');
  const { call } = harness();
  const created = JSON.parse(await call('tester_run', { cwd: repo.root, targets: [{ repo: repo.root, kind: 'commit', ref: 'HEAD' }] }));
  assert.equal(created.mode, 'git');
  assert.equal(created.targets.length, 1);
  assert.equal(created.targets[0].files, 1, '展开出来的是文件条数（具体清单看 label）');
  assert.match(created.scope, /被选中的那次提交/);
});

test('tester_finding：缺根因被拒；带命令与输出记成已验证，否则仅静态', async () => {
  const { call } = harness();
  await call('tester_run', { title: '记录纪律' });

  const refused = JSON.parse(await call('tester_finding', { title: '无根因', kind: 'bug', severity: 'major', area: 'a', cause: ' ' }));
  assert.ok(refused.refused, '只说现象不叫发现');

  const verified = JSON.parse(await call('tester_finding', { title: '有证据', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' }));
  assert.equal(verified.evidenceLevel, 'verified');
  assert.match(verified.note, /可复现的问题列表/);

  const staticOne = JSON.parse(await call('tester_finding', { title: '只有主张', kind: 'risk', severity: 'minor', area: 'a', cause: '读代码看到的' }));
  assert.equal(staticOne.evidenceLevel, 'static');
  assert.match(staticOne.note, /未验证的怀疑/);
});

test('tester_plan + tester_report：方案进报告，报告把阶段推到 done', async () => {
  const { store, call } = harness();
  await call('tester_run', { title: '出报告' });
  await call('tester_finding', { title: '一条已跑的', kind: 'bug', severity: 'blocker', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
  const planned = JSON.parse(await call('tester_plan', { unit: ['断言首轮带交接块'], e2e: ['真机切一次模型'] }));
  assert.equal(planned.unit, 1);
  assert.equal(planned.e2e, 1);

  const report = await call('tester_report');
  assert.match(report, /一条已跑的/);
  assert.match(report, /断言首轮带交接块/);
  assert.equal(store.current()?.phase, 'done', '出了报告 → 流程走完');

  const status = JSON.parse(await call('tester_status'));
  assert.equal(status.run.phase, 'done');
  assert.equal(status.scorecard.verified, 1);
});

test('tester_dispatch：没有子代理服务时明说；有服务时 wait 直接拿到结局', async () => {
  const without = harness();
  await without.call('tester_run', { title: '不能并行' });
  const unavailable = JSON.parse(await without.call('tester_dispatch', { tasks: [{ label: 'A', area: 'a', prompt: 'p' }] }));
  assert.match(unavailable.unavailable, /subagents/);
  assert.equal(without.store.current()?.tasks.length, 0, '不能并行就不该留一个假装在跑的任务');

  const fake = fakeSubagents(() => ({ structured: findingsPayload('A') }));
  const withSeam = harness(fake.seam);
  await withSeam.call('tester_run', { title: '可以并行' });
  const result = JSON.parse(await withSeam.call('tester_dispatch', { tasks: [{ label: 'A', area: 'a', prompt: 'p' }], wait: true }));
  assert.equal(result.provider, 'spawn');
  assert.equal(result.settled.length, 1);
  assert.equal(result.settled[0].state, 'ok');
  assert.equal(withSeam.store.current()?.findings.length, 2);
});
