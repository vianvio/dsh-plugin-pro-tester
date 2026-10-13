/**
 * 两种入口的一致性：**同一份选择 / 同一个未知方向，工具与面板必须给同一个结论**。
 *
 * 从 `test/panel-rpc.test.ts` 拆出来（预算 260 行）。这两条钉的是审计发现 f_bebc7cc4 与 f_5befb13d：
 * "哪些勾选合法"和"哪些方向合法"都只能有一份判据，静默丢与"报成功"都是不可接受的。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { panelDeps as deps } from './helpers/panel-deps.js';
import { makeRepo } from './helpers/git-repo.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { snapshot } from '../src/pro-tester/persistence/run-store.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { reportFileIo } from './helpers/report-io.js';
import { runCaseRequest } from '../src/pro-tester/domain/panel-endpoints.js';

test('未知方向：面板 dispatch 与 new、与工具一样拒（真发现 f_5befb13d）', async () => {
  const d = deps('unknown-strategy-dispatch');
  await handlePanelEndpoint('pro-tester/new', { title: '先有 run', strategies: ['architecture'] }, d);
  const before = d.store.current()!.tasks.length;
  const events = d.store.current()!.events.length;

  const reply = await handlePanelEndpoint('pro-tester/dispatch', { strategies: ['architecture', 'not-a-real-strategy'] }, d);
  assert.equal(reply.ok, false, '未知方向不许静默丢，更不许回 dispatched:true');
  assert.match(reply.error?.message ?? '', /没有登记这些分析方向：not-a-real-strategy/);
  assert.equal(d.store.current()!.tasks.length, before, '拒了就不该派任何探针');
  assert.equal(d.store.current()!.events.length, events, '拒了就不该往时间线里写"派了多少"——什么都没做不能看起来做成了');
});

test('同一份勾选（含空 repo）经工具与面板得到同一种范围，不静默丢（真发现 f_bebc7cc4）', async () => {
  const repo = makeRepo();
  repo.write('x.txt', 'x\n');
  repo.commit('只有一次提交');
  const d = deps('selection-parity');
  const tools = new Map(goodTesterTools({ storeFor: () => d.store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((tool) => [tool.name, tool]));
  // 发现里那条原样的 payload：空 repo —— 从前工具静默丢掉它、面板却接受并绑到唯一仓库。
  const selections = [{ repo: '', kind: 'commit', ref: 'HEAD' }];

  const fromTool = JSON.parse(String(await tools.get('tester_run')!.execute({ cwd: repo.root, targets: selections, description: '空 repo' }, {} as never))) as { mode: string; targets: { error?: string }[] };
  const toolScope = snapshot(d.store.current()!)!.scope;

  const paneled = await handlePanelEndpoint('pro-tester/new', { sessionId: 's1', cwd: repo.root, targets: selections, description: '空 repo' }, { ...d, resolveParent: () => undefined });
  assert.equal(paneled.ok, true, paneled.error?.message ?? '');
  const panelScope = (paneled.value as { run: { scope: unknown } }).run.scope;

  assert.equal(fromTool.mode, 'git', '选了 targets 就是 git 那条路（即使里面有一条不合法）');
  assert.deepEqual(panelScope, toolScope, '同一份 payload → 同一种 scope（逐字一致）');
  assert.match(fromTool.targets[0]!.error ?? '', /repo 为空/, '工具那条路不许把这条静默丢掉');
  assert.match((panelScope as { targets: { error?: string }[] }).targets[0]!.error ?? '', /repo 为空/, '面板那条路也要如实说');
  assert.equal((panelScope as { targets: { files: string[] }[] }).targets[0]!.files.length, 0, '不合法的那条没有范围，不能假装有');
});

test('两条入口写出来的形状只有一种：同一意图经 tester_run 与面板 new，scope / 标题 / 开跑事件逐字一致', async () => {
  const d = deps('both-entries');
  const tools = new Map(goodTesterTools({ storeFor: () => d.store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((tool) => [tool.name, tool]));
  await tools.get('tester_run')!.execute({ description: '换座席时的上下文交接', paths: ['src'] }, {} as never);
  const fromTool = snapshot(d.store.current()!)!;

  await d.store.clear();
  const paneled = await handlePanelEndpoint('pro-tester/new', { description: '换座席时的上下文交接', paths: ['src'] }, { ...d, resolveParent: () => undefined });
  assert.equal(paneled.ok, true, paneled.error?.message ?? '');
  const fromPanel = (paneled.value as { run: { title: string; scope: unknown; events: { message: string }[] } }).run;

  // 范围构造只有一份（`dispatch/start-run.ts` 的 startRun）：claim、标题兜底、开跑文案都不许两边各写。
  assert.deepEqual(fromPanel.scope, fromTool.scope, '同一意图 → 同一种 scope');
  assert.equal(fromPanel.title, fromTool.title, '同一意图 → 同一个标题兜底');
  assert.equal(fromPanel.events[0]?.message, fromTool.events[0]?.message, '同一意图 → 同一句开跑文案');
});

test('跑用例失败：端点层也留一行（sessionId / runId / finding）（真发现 f_3bd2e917）', async () => {
  const logs: { message: string; data?: Record<string, unknown> }[] = [];
  const d = deps('run-case-failure');
  const created = await handlePanelEndpoint('pro-tester/new', { sessionId: 's1', title: '跑用例' }, d);
  assert.equal(created.ok, true, created.error?.message ?? '');
  const runId = (created.value as { run: { id: string } }).run.id;

  const withRunCase = {
    ...d,
    log: (message: string, data?: Record<string, unknown>) => logs.push({ message, ...(data ? { data } : {}) }),
    runCase: async () => ({ ok: false as const, reason: '找不到这条发现：f_missing' }),
  };
  // 请求体用**共享的构造函数**（`runCaseRequest`）：面板与端点各写一遍键名，改一边就是"点了没反应"
  // （真发现：面板发 id、端点读 findingId）。
  const reply = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s1', 'f_missing'), withRunCase);
  assert.equal(reply.ok, false, '失败要如实回绝，不许假装跑过了');
  assert.match(reply.error?.message ?? '', /找不到这条发现/);
  // 从前只有成功那一步记日志：发现不存在 / 没有用例在端点层零痕迹（真发现 f_3bd2e917）。
  const line = logs.find((item) => item.message === '跑用例失败');
  assert.ok(line, `失败分支必须留一行：${logs.map((item) => item.message).join('、')}`);
  assert.equal(line.data?.sessionId, 's1');
  assert.equal(line.data?.runId, runId);
  assert.equal(line.data?.finding, 'f_missing');
});
