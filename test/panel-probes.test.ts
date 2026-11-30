/**
 * 面板派探针的那条路：**新建即开跑**，失败可恢复（「重跑」），派不出去就如实说。
 *
 * 为什么单独一个文件：这四件事同一个前提——`parent`。真子代理驱动要读 `parent.options` 与
 * `parent.ctx`，面板第一次上线时传的是 `undefined`，于是四个探针全挂在驱动里
 * （`Cannot read properties of undefined (reading 'options')`，0 条命令 0 条发现）。
 * 这里每一条都盯着"父代理到底传没传对"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { panelDeps as deps } from './helpers/panel-deps.js';
import { scratchPath } from './helpers/scratch.js';
import { fakeParent, fakeSubagents } from './helpers/subagents.js';
import { makeAnalysisFixture } from './helpers/analysis-fixture.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { STRATEGY_IDS } from '../src/pro-tester/domain/strategy.js';
import { testWebRecipe } from './helpers/web-recipe.js';

test('面板重跑方向：按选中的方向分派，与工具走同一条 dispatch', async () => {
  const fixture = makeAnalysisFixture();
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [{ command: 'echo hi', output: 'hi' }], findings: [] } }));
  const store = new RunStore(scratchPath('panel-dispatch.json'));
  const d = { store, storeFor: () => store, subagents: fake.seam, log: () => undefined, webRecipe: testWebRecipe, resolveParent: () => fakeParent() };

  const created = await handlePanelEndpoint('pro-tester/new', { title: '面板派', paths: [fixture.srcDir], strategies: ['duplication'] }, d);
  assert.deepEqual((created.value as { run: { scope: { strategies: string[] } } }).run.scope.strategies, ['duplication'], '新建时选的方向要存进 run');

  const reply = await handlePanelEndpoint('pro-tester/dispatch', { strategies: ['duplication'] }, d);
  assert.equal(reply.ok, true, reply.error?.message ?? '');
  assert.equal((reply.value as { started: unknown[] }).started.length, 1);
  assert.equal(store.current()!.tasks.at(-1)!.strategy, 'duplication');
  assert.ok(store.current()!.evidence.some((item) => item.source === 'facts:duplication'), '事实照常归档');
});

test('新建 = 开跑：新建之后探针已经在跑，不需要再点一次', async () => {
  const fixture = makeAnalysisFixture();
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  const store = new RunStore(scratchPath('panel-autostart.json'));
  const d = { store, storeFor: () => store, subagents: fake.seam, log: () => undefined, webRecipe: testWebRecipe, resolveParent: () => fakeParent() };

  const created = await handlePanelEndpoint('pro-tester/new', { title: '新建就开跑', paths: [fixture.srcDir] }, d);
  assert.equal(created.ok, true, created.error?.message ?? '');
  const value = created.value as { run: { tasks: { strategy?: string; state: string }[] }; autoDispatch: { started: boolean; tasks?: number } };

  const { PROBE_STRATEGIES } = await import('../src/pro-tester/domain/strategy.js');
  assert.equal(value.autoDispatch.started, true, '新建的那一刻就该把探针放出去');
  assert.equal(value.autoDispatch.tasks, PROBE_STRATEGIES.length, '默认每个代码探测方向都跑');
  assert.deepEqual(
    value.run.tasks.map((task) => task.strategy).sort(),
    [...PROBE_STRATEGIES].sort(),
    '面板上立刻就能看到每个方向的探针',
  );
  // 探针真的被派出去了（假缝真的收到了提示词），不是只写了几行状态。
  for (let tick = 0; tick < 200 && store.current()!.tasks.some((task) => task.state !== 'ok'); tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fake.prompts.length, PROBE_STRATEGIES.length);
  assert.equal(store.current()!.tasks.every((task) => task.state === 'ok'), true);
});

test('自动开跑派不出去：run 照建，原因记进时间线，面板不会看到"点了没反应"', async () => {
  const fixture = makeAnalysisFixture();
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  const store = new RunStore(scratchPath('panel-autostart-refused.json'));
  // 拿不到这个会话的活代理（面板从设置页打开、或会话不在内存里）。
  const d = { store, storeFor: () => store, subagents: fake.seam, log: () => undefined, webRecipe: testWebRecipe, resolveParent: () => undefined };

  const created = await handlePanelEndpoint('pro-tester/new', { title: '没拿到活代理', paths: [fixture.srcDir] }, d);
  assert.equal(created.ok, true, '新建本身必须成功：派不出去不等于这次测试不存在');
  const value = created.value as { run: { tasks: unknown[]; events: { message: string }[] }; autoDispatch: { started: boolean; reason?: string } };
  assert.equal(value.autoDispatch.started, false);
  assert.match(value.autoDispatch.reason ?? '', /父代理/);
  assert.equal(value.run.tasks.length, 0, '一个探针都没派出去——绝不假装派了');
  assert.equal(fake.prompts.length, 0);
  assert.ok(
    value.run.events.some((event) => /自动开跑失败/.test(event.message)),
    '原因要留在 run 里：面板只读 run',
  );
  // 刷新页面也要看得见（原因落盘了，不只是内存里的一个字符串）。
  await store.load(true);
  assert.ok(store.current()!.events.some((event) => /自动开跑失败/.test(event.message)));
  // 重跑那条路也会如实报错（手动按钮更不能假装成功）。
  const rerun = await handlePanelEndpoint('pro-tester/dispatch', { strategies: ['architecture'] }, d);
  assert.equal(rerun.ok, false);
  assert.match(rerun.error?.message ?? '', /父代理/);
});

test('重跑：没有 run / 不能并行 / 没有父代理时都如实报错，不假装成功', async () => {
  const empty = deps('panel-dispatch-empty');
  const noRun = await handlePanelEndpoint('pro-tester/dispatch', {}, empty);
  assert.equal(noRun.ok, false);
  assert.match(noRun.error?.message ?? '', /还没有 run/);

  const created = await handlePanelEndpoint('pro-tester/new', { title: '没有并行' }, empty);
  assert.equal(created.ok, true);
  const withoutSeam = { store: empty.store, storeFor: () => empty.store, subagents: undefined, log: () => undefined, webRecipe: testWebRecipe, resolveParent: () => fakeParent() };
  const reply = await handlePanelEndpoint('pro-tester/dispatch', { strategies: ['architecture'] }, withoutSeam);
  assert.equal(reply.ok, false);
  assert.match(reply.error?.message ?? '', /subagents/);
});


test('自动开跑的失败原因要落在 store 那份 run 上：并发重读盘也不许丢', async () => {
  const fixture = makeAnalysisFixture();
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  const path = scratchPath('panel-autostart-reload.json');
  const store = new RunStore(path);
  // 模拟"写这条原因的时候，别人刚好重读了一次盘"（`tester_status` 就会做这件事）：
  // 第 1 次写是新建时给 run 落盘（那时磁盘上还没有这份 run，重读会把它抹掉，不是我们要测的）；
  // 从第 2 次写起（= 写失败原因那次）在写之前重读一次盘。
  // 旧写法是 pushEvent(捕获的 run) + store.persist()：那一刻 store 里已经是重读进来的副本，
  // 写下去的正是"没有这条原因"的那一份——面板上永远看不到它。
  const persist = store.persist.bind(store);
  let writes = 0;
  store.persist = async (target) => {
    writes += 1;
    if (writes >= 2) await store.load(true);
    await persist(target);
  };
  const d = { store, storeFor: () => store, subagents: fake.seam, log: () => undefined, webRecipe: testWebRecipe, resolveParent: () => undefined };

  const created = await handlePanelEndpoint('pro-tester/new', { title: '重读盘', paths: [fixture.srcDir] }, d);
  assert.equal((created.value as { autoDispatch: { started: boolean } }).autoDispatch.started, false);
  assert.ok(writes >= 2, '这条原因确实写了一次盘');

  const onDisk = new RunStore(path);
  await onDisk.load(true);
  assert.ok(
    onDisk.current()?.events.some((event) => /自动开跑失败/.test(event.message)),
    '失败原因必须落在磁盘上那份 run 里（面板只读 run，别的都看不见）',
  );
});
