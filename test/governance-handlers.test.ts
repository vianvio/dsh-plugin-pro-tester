/**
 * 治理的两条动作端点与工具的**边界**：投不出去、拒收、以及"只改状态不清空其它字段"。
 *
 * 这条补的是覆盖率报表里最大的两块空白（`panel-rpc/governance-handlers.ts` 与 `tools/coverage.ts`
 * 的未覆盖分支）——它们恰好也是**最会悄悄出错**的地方：投递失败却回"已投"，或"只把状态改成
 * confirmed"顺手把 steps 清空。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { panelHandlers } from '../src/pro-tester/panel-rpc/handlers.js';
import { loadGovernance, saveGovernance } from '../src/pro-tester/persistence/governance-store.js';
import { normalizeGovernance } from '../src/pro-tester/domain/governance.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { fakeParent } from './helpers/subagents.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { reportFileIo } from './helpers/report-io.js';
import type { GovernanceState } from '../src/pro-tester/domain/governance.js';

/** 造一份种子治理状态（走真落盘，端点读的就是它）。 */
async function seeded(): Promise<{ repo: string; state: GovernanceState; deps: Record<string, unknown> }> {
  const repo = mkdtempSync(join(tmpdir(), 'gov-handlers-'));
  const state = normalizeGovernance(
    {
      scenarios: [{ id: 'sc_1', name: '下单到支付', steps: ['下单', '支付'], expected: '订单 paid', status: 'proposed', at: 1 }],
      cases: [{ id: 'case_1', kind: 'e2e', purpose: '走通下单', code: '', target: 'test/e2e-full-flow.test.ts', scenarioId: 'sc_1', status: 'new', at: 1 }],
    },
    repo,
  );
  await saveGovernance(state);
  return { repo, state, deps: {} };
}

const call = async (endpoint: 'pro-tester/scenario' | 'pro-tester/new', body: Record<string, unknown>, repo: string, extra: Record<string, unknown> = {}) =>
  panelHandlers[endpoint]!({ sessionId: 's', cwd: repo, ...body } as never, {
    storeFor: () => new RunStore(scratchPath(`gov-handlers-${Math.random().toString(36).slice(2)}.json`)),
    subagents: undefined,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    log: () => undefined,
    logWarn: () => undefined,
    ...extra,
  } as never);

test('场景端点：非法状态与不认识的 id 都如实拒（不静默改数据）', async () => {
  const { repo } = await seeded();
  await assert.rejects(() => call('pro-tester/scenario', { id: 'sc_1', status: 'maybe' }, repo), /只支持 confirmed \/ rejected/);
  await assert.rejects(() => call('pro-tester/scenario', { status: 'confirmed' }, repo), /没给场景 id/);
  await assert.rejects(() => call('pro-tester/scenario', { id: 'nope', status: 'confirmed' }, repo), /没有场景 nope/);
});

test('场景标「不需要」= 删掉它，并淘汰它名下的用例（用户口径：没必要记录）', async () => {
  const { repo } = await seeded();
  const reply = (await call('pro-tester/scenario', { id: 'sc_1', status: 'rejected' }, repo)) as { removed?: string; scenarios: unknown[] };
  assert.equal(reply.removed, '下单到支付', '回执要说清删了哪条');
  assert.deepEqual(reply.scenarios, [], '场景没了');
  const { state } = await loadGovernance(repo);
  assert.deepEqual(state.scenarios, []);
  assert.equal(state.cases[0]!.status, 'dropped', '它名下的用例一起淘汰');
});

test('治理执行统一走 pro-tester/new（mode=governance）：自动落成治理模式并按治理三方向开跑', async () => {
  const { repo } = await seeded();
  const { fakeSubagents, findingsPayload } = await import('./helpers/subagents.js');
  const fake = fakeSubagents(({ label }) => ({ structured: findingsPayload(label) }));
  const store = new RunStore(scratchPath(`gov-new-${Math.random().toString(36).slice(2)}.json`));
  const created = (await call('pro-tester/new', { mode: 'governance' }, repo, { storeFor: () => store, subagents: fake.seam })) as {
    run: { title: string; scope: { mode: string }; tasks: { strategy?: string }[] };
    autoDispatch: { started: boolean; tasks?: number };
  };
  assert.equal(created.run.scope.mode, 'governance');
  assert.match(created.run.title, /测试套件治理/);
  assert.equal(created.autoDispatch.started, true);
  assert.deepEqual(created.run.tasks.map((t) => t.strategy).sort(), ['suite-consolidate', 'suite-coverage', 'suite-hygiene']);
});

test('tester_coverage：只把状态改成 confirmed，不许把 steps / expected 清空', async () => {
  const store = new RunStore(scratchPath(`gov-merge-${Math.random().toString(36).slice(2)}.json`));
  const tools = new Map(
    goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((tool) => [tool.name, tool]),
  );
  const repo = mkdtempSync(join(tmpdir(), 'gov-merge-repo-'));
  const exec = { agent: { ...fakeParent(), session: { id: 's', header: { cwd: repo } } }, signal: new AbortController().signal } as never;
  await tools.get('tester_coverage')!.execute({ scenarios: [{ name: '退款到账', steps: ['申请', '到账'], expected: '钱到账', status: 'proposed' }] }, exec);
  const { state } = await loadGovernance(repo);
  const id = state.scenarios[0]!.id;
  await tools.get('tester_coverage')!.execute({ scenarios: [{ id, status: 'confirmed' }] }, exec);
  const after = (await loadGovernance(repo)).state.scenarios[0]!;
  assert.equal(after.status, 'confirmed');
  assert.deepEqual(after.steps, ['申请', '到账'], '只改状态：步骤不许被清空');
  assert.equal(after.expected, '钱到账', '验收点也不许被清空');
});

test('「停止」端点：在跑/排队的任务落成 aborted、子代理全关、回执说清关了几个', async () => {
  const { RunStore } = await import('../src/pro-tester/persistence/run-store.js');
  const { scratchPath } = await import('./helpers/scratch.js');
  const { createRun, startTask, pushEvent } = await import('../src/pro-tester/persistence/mutations.js');
  const { testWebRecipe } = await import('./helpers/web-recipe.js');
  const { fakeParent } = await import('./helpers/subagents.js');

  const repo = mkdtempSync(join(tmpdir(), 'stop-repo-'));
  const store = new RunStore(scratchPath(`stop-${Math.random().toString(36).slice(2)}.json`));
  const run = createRun('急停', { paths: ['src'], repo });
  const running = startTask(run, { label: '探针', area: 'a', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构' });
  const queued = startTask(run, { label: '复核', area: 'b', prompt: 'p', provider: 'spawn', checkOf: 'f1' });
  const done = startTask(run, { label: '早跑完的', area: 'c', prompt: 'p', provider: 'spawn' });
  done.state = 'ok';
  running.state = 'running';
  store.set(run);

  const stoppedSessions: (string | undefined)[] = [];
  const deps = {
    storeFor: () => store,
    subagents: undefined,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    log: () => undefined,
    logWarn: () => undefined,
    stopSession: async (sessionId?: string) => {
      stoppedSessions.push(sessionId);
      return { children: 2, errors: [] };
    },
  };
  const reply = (await panelHandlers['pro-tester/stop']!({ sessionId: 's-stop', cwd: repo } as never, deps as never)) as { stopped: number; children: number; errors: string[] };
  assert.deepEqual(stoppedSessions, ['s-stop'], '停止要按**这个会话**执行（别停错人）');
  assert.equal(reply.children, 2, '回执里带上关了几个子代理');
  assert.equal(reply.stopped, 2, '在跑 + 排队的两条都要落定');
  const after = store.current()!;
  assert.deepEqual(after.tasks.map((task) => task.state), ['aborted', 'aborted', 'ok'], '在跑/排队的 → aborted；已经跑完的不许被动');
  assert.match(after.tasks[0]!.error ?? '', /用户点了停止/, '状态里写清是谁停的');
  assert.ok(after.events.some((event) => String(event.message ?? '').includes('停止：2 个')), '时间线上要留一条');

  // 没有接停止开关的宿主：如实说出来，不假装停成功（但任务状态照旧落定，免得面板一直转）。
  const noStop = { ...deps, stopSession: undefined };
  const again = (await panelHandlers['pro-tester/stop']!({ sessionId: 's-stop', cwd: repo } as never, noStop as never)) as { errors: string[] };
  assert.equal(again.errors.length, 1);
  assert.match(again.errors[0]!, /没接上停止开关/);
});
