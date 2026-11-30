/**
 * 工具层单测：九个工具的契约、两种入口、记录纪律、方案与报告、分派的降级路径。
 *
 * 工具是**模型唯一看得见的接口**，所以这里断言的是返回值（模型读到的 JSON），不是内部实现。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { scratchPath } from './helpers/scratch.js';
import { execCtx } from './helpers/exec-ctx.js';
import { reportFileIo } from './helpers/report-io.js';
import { fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { makeRepo } from './helpers/git-repo.js';
import { makeAnalysisFixture } from './helpers/analysis-fixture.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { goodTesterTools, TOOL_NAMES } from '../src/pro-tester/tools/index.js';
import type { SubagentSeam } from '../src/pro-tester/dispatch/seam.js';
import { STRATEGY_IDS } from '../src/pro-tester/domain/strategy.js';
import { testWebRecipe } from './helpers/web-recipe.js';

interface LogLine {
  message: string;
  data?: Record<string, unknown>;
}

function harness(subagents?: SubagentSeam) {
  const store = new RunStore(scratchPath(`tools-${Math.random().toString(36).slice(2)}.json`));
  const logs: LogLine[] = [];
  // 日志口不再是一个空函数：真发现 f_f2dbbd1a 说的就是"工具自己一次都没调它"，这里要能看见。
  const tools = new Map(
    goodTesterTools({
      storeFor: () => store,
      subagents: () => subagents,
      webRecipe: testWebRecipe, // "怎么搜"那段由宿主注入（生产见 host/install.ts）
      reportFile: reportFileIo, // 报告真写进临时工作区（假具会让"路径算错"这类故障测不出来）
      log: (message, data) => logs.push({ message, ...(data ? { data } : {}) }),
    }).map((tool) => [tool.name, tool]),
  );
  const call = async (name: string, args: unknown = {}): Promise<string> => String(await tools.get(name)!.execute(args, execCtx()));
  return { store, tools, call, logs };
}

test('工具的名字与清单是契约（模型按名字调）', () => {
  const { tools } = harness();
  assert.deepEqual([...tools.keys()], [...TOOL_NAMES]);
  assert.deepEqual([...tools.keys()].sort(), ['tester_coverage', 'tester_dispatch', 'tester_finding', 'tester_report', 'tester_resolve', 'tester_run', 'tester_status', 'tester_strategies', 'tester_targets']);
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
  assert.deepEqual(listed.strategies.map((strategy) => strategy.id), [...STRATEGY_IDS], '方向清单只有一份');
  assert.deepEqual(listed.strategies.find((strategy) => strategy.id === 'architecture')?.facts.map((fact) => fact.id), ['size', 'deps', 'structure']);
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

test('tester_finding 收"可执行用例"：带了就收下并在回话里说清，没带就如实说是"只有一句话"', async () => {
  const { store, call } = harness();
  await call('tester_run', { title: '用例' });
  // 带 case：回话要说清这条能跑（模型据此知道它下次还该这么写）。
  const withCase = JSON.parse(
    await call('tester_finding', { title: '加法坏了', kind: 'bug', severity: 'major', area: 'math', cause: 'math.ts:1 实现写错', case: { code: "test('加法', () => { assert.equal(1 + 1, 2); });", target: 'test/math.test.ts' } }),
  );
  assert.match(withCase.case, /带了可执行用例/);
  const stored = store.current()!.findings.find((finding) => finding.title === '加法坏了')!;
  assert.equal(stored.case?.target, 'test/math.test.ts');
  assert.equal(stored.case?.code.includes('加法'), true);

  // 不带 case：回话也要如实说——面板上它会被标成「无用例」。
  const withoutCase = JSON.parse(await call('tester_finding', { title: '没用例的怀疑', kind: 'risk', severity: 'minor', area: 'x', cause: '读代码' }));
  assert.match(withoutCase.case, /没有可执行用例/);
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

test('tester_run 不自动开跑：它把"下一步派探针"写进 next（两条入口的分工是明说的，不是漏做）', async () => {
  const fake = fakeSubagents(() => ({ structured: findingsPayload('A') }));
  const { store, call } = harness(fake.seam);
  const created = JSON.parse(await call('tester_run', { title: '工具入口', paths: ['src'] })) as { next: string[] };
  assert.equal(store.current()!.tasks.length, 0, '工具前面站着模型：不替它决定这次要跑哪些方向');
  assert.equal(fake.prompts.length, 0, '一个子代理都不该被启动');
  assert.ok(created.next.some((step) => /tester_dispatch/.test(step)), 'next 里要指名道姓：用 tester_dispatch 去派');
});

test('落盘写不进去时：tester_finding / tester_report 如实报错，不许回"已记上了"', async () => {
  // 真事故（blocker）：`persist` 从前吞掉写盘错误 → 工具回"已记成已验证"、盘上什么都没有。store 层的判据在
  // persistence.test.ts；这一条钉的是**模型真正看见的那一层**（工具返回值）。
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'tools-persist-'));
  const blocker = join(dir, 'not-a-dir');
  writeFileSync(blocker, 'x'); // 父路径是普通文件：写它下面必然失败
  const store = new RunStore(join(blocker, 'run.json'));
  store.set(createRun('落盘失败', { paths: ['src'] }));
  const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((tool) => [tool.name, tool]));
  const call = (name: string, args: unknown = {}) => tools.get(name)!.execute(args, execCtx());

  await assert.rejects(
    () => call('tester_finding', { title: '一条真跑过的发现', kind: 'bug', severity: 'major', area: 'x', cause: '条件写反', where: 'a.ts:1', command: 'node probe.mjs', output: 'boom', exitCode: 1 }),
    /没有落盘/,
    '工具层必须如实报错：回一句"已记成……"等于让模型相信一个盘上不存在的结论',
  );
  await assert.rejects(() => call('tester_report', {}), /没有落盘/);
});

test('工具入口 / 校验 / 拒绝三环都留痕（真发现 f_f2dbbd1a）', async () => {
  const { call, logs } = harness();

  // 1) 入口：每次调用一行，带工具名与关键参数。
  const created = JSON.parse(await call('tester_run', { title: '留痕', paths: ['src'] })) as { runId: string };
  const entry = logs.find((line) => line.message === 'tester_run：调用');
  assert.ok(entry, `入口要留痕：${logs.map((line) => line.message).join('、')}`);
  assert.equal(entry.data?.sessionId, 'session-tools', '日志里要能对上哪个会话（fakeParent 的会话 id）');
  assert.deepEqual(entry.data?.args, { title: '留痕', paths: ['src'] });

  // 2) 插件级校验失败：requireRun（还没有 run）必须留一行"失败"。
  const bare = harness();
  await assert.rejects(() => bare.call('tester_finding', { title: 'x', kind: 'bug', severity: 'minor', area: 'a', cause: 'c' }), /还没有 run/);
  const failed = bare.logs.find((line) => line.message === 'tester_finding：失败');
  assert.ok(failed, '校验失败要留痕');
  assert.match(String(failed.data?.error), /还没有 run/);
  assert.equal(failed.data?.sessionId, 'session-tools');

  // 3) 被宪法拒绝（FindingRefused）：也要留一行，且说明原因。
  const refused = JSON.parse(await call('tester_finding', { title: '没有根因', kind: 'bug', severity: 'major', area: 'a', cause: ' ' })) as { refused?: string };
  assert.ok(refused.refused);
  const refusal = logs.find((line) => line.message === 'tester_finding：被拒');
  assert.ok(refusal, '被拒要留痕：一次"发现必须写根因"的拒绝不该在日志里查不到');
  assert.equal(refusal.data?.runId, created.runId);
  assert.match(String(refusal.data?.reason), /根因/);

  // 4) 记下一条也留痕：日志里能对上"它凭什么算已验证"。
  await call('tester_finding', { title: '有证据', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
  const recorded = logs.find((line) => line.message === 'tester_finding：记下一条');
  assert.equal(recorded?.data?.evidenceLevel, 'verified');
});

test('tester_dispatch 与面板一样拒未知方向：不静默丢，也不回"成功"（真发现 f_5befb13d）', async () => {
  const fake = fakeSubagents(() => ({ structured: findingsPayload('A') }));
  const { call, store, logs } = harness(fake.seam);
  await call('tester_run', { title: '未知方向', paths: ['src'] });

  // 工具这条路的"拒"在参数 schema 的 enum 上（`defineTool` 在自己的 execute 里校验，所以入口/失败都留得下痕）；面板那条路拒在 `splitStrategies` 上。都拒、都不派。
  await assert.rejects(
    () => call('tester_dispatch', { strategies: ['architecture', 'not-a-real-strategy'] }),
    /must be one of|没有登记这些分析方向/,
    '未知方向不许静默丢（工具那条路由 schema enum 拒）',
  );
  assert.equal(store.current()!.tasks.length, 0, '拒了就不该派探针');
  assert.equal(fake.prompts.length, 0, '一个子代理都不该被启动');
  const failure = logs.find((line) => line.message === 'tester_dispatch：失败');
  assert.ok(failure, '被拒也要留痕');
  // schema 的错误文案不回声那个坏值，所以入口那行必须带着它——"被拒的是哪个 id"要查得到。
  const entry = logs.find((line) => line.message === 'tester_dispatch：调用');
  assert.match(JSON.stringify(entry?.data?.args), /not-a-real-strategy/);
});

test('tester_resolve：正常写回 fixed/wontfix/manual 归宿，且拦截空数组、未知 id、非法状态与缺 note', async () => {
  const { store, call } = harness();
  await assert.rejects(() => call('tester_resolve', { outcomes: [{ id: 'f_1', status: 'fixed' }] }), /还没有 run|先开一次测试/);

  await call('tester_run', { title: '归宿写回' });
  const f1 = JSON.parse(await call('tester_finding', { title: '条目 1', kind: 'bug', severity: 'major', area: 'a', cause: 'a.ts:1', command: 'pwd', output: '/tmp' })) as { id: string };
  const f2 = JSON.parse(await call('tester_finding', { title: '条目 2', kind: 'risk', severity: 'minor', area: 'b', cause: 'b.ts:2', command: 'pwd', output: '/tmp' })) as { id: string };
  const f3 = JSON.parse(await call('tester_finding', { title: '条目 3', kind: 'bug', severity: 'blocker', area: 'c', cause: 'c.ts:3', command: 'pwd', output: '/tmp' })) as { id: string };

  // 异常入参全部如实拒绝
  await assert.rejects(() => call('tester_resolve', { outcomes: [] }), /没有给 outcomes|至少/);
  await assert.rejects(() => call('tester_resolve', { outcomes: [{ id: '', status: 'fixed' }] }), /没给 id/);
  await assert.rejects(() => call('tester_resolve', { outcomes: [{ id: 'f_unknown', status: 'fixed' }] }), /清单里没有这条发现/);
  await assert.rejects(() => call('tester_resolve', { outcomes: [{ id: f1.id, status: 'bogus' }] }), /fixed|wontfix|manual|must be one of/);
  await assert.rejects(() => call('tester_resolve', { outcomes: [{ id: f2.id, status: 'wontfix' }] }), /必须写理由|note/);
  await assert.rejects(() => call('tester_resolve', { outcomes: [{ id: f3.id, status: 'manual', note: '   ' }] }), /必须写理由|note/);

  // 正常写回三种归宿
  const resolved = JSON.parse(
    await call('tester_resolve', {
      outcomes: [
        { id: f1.id, status: 'fixed' },
        { id: f2.id, status: 'wontfix', note: '刻意保留行为' },
        { id: f3.id, status: 'manual', note: '请确认 c.ts:3 策略' },
      ],
    }),
  ) as { written: { id: string; status: string }[] };
  assert.equal(resolved.written.length, 3);
  const results = store.current()!.checklist?.results ?? {};
  assert.equal(results[f1.id]?.status, 'fixed');
  assert.equal(results[f2.id]?.status, 'wontfix');
  assert.equal(results[f2.id]?.note, '刻意保留行为');
  assert.equal(results[f3.id]?.status, 'manual');
  assert.equal(results[f3.id]?.note, '请确认 c.ts:3 策略');
});
