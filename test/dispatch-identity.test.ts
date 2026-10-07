/**
 * 分派的**身份不变量**：探针跑完的结果必须落到 store 当前那一份 run 上。
 *
 * 背景是一次真事故（2026-10-02）：4 个探针里 1 个被桥接拒了，另外 3 个跑了 4~5 分钟、
 * 结构化结果都交了，面板上却一直是"跑着"，0 条命令 0 条发现，磁盘上那份 run 的最后一次变动停在
 * 分派那一秒。原因不是探针，是**探针自己**：它在 22:32:38 调了一次 `tester_status`，
 * 而 `tester_status` 会强制重读盘（`store.load(true)`）——store 里的 Run 被换成一个新对象，
 * 分派那边还攥着旧对象往下改，于是结果全写进了没人再读的副本。
 *
 * 这里把那条链子钉死：分派期间重读盘，结果照样落在 store 那份上；run 被整个换掉时不往旧 run 里写。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatch } from '../src/pro-tester/dispatch/pool.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { dispatchDeps } from './helpers/dispatch-deps.js';

const step = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('探针在飞的时候有人重读盘（tester_status）：结果照样落进那份 run，不会永远"跑着"', async () => {
  const run = createRun('重读盘', { paths: ['src'] });
  const fake = fakeSubagents(() => ({ structured: findingsPayload('A') }), { delayMs: 60 });
  const deps = dispatchDeps(run, { subagents: fake.seam });

  const started = await dispatch(deps, { tasks: [{ label: 'A 交互', area: 'a', prompt: '跑 A' }] });
  assert.equal(started.started.length, 1);
  assert.equal(deps.store.current()!.tasks[0]!.state, 'running');

  // 探针还在飞，这时**探针自己调了 tester_status**：它每次都强制重读盘。
  await deps.store.load(true);
  // 重读盘**可能**把 store 里那份 run 换成新对象（没有并发写入时就会换；期间有人落过盘，则保留内存里
  // 那份更新的——决不许把"写之前"的旧副本装回去，那是另一条测试守的事）。这里钉的是最后那条不变量：
  // 不管换不换，**权威状态始终是 store 当前那份**，分派那边攥着的旧引用不再是权威。
  assert.equal(deps.store.current()!.id, run.id, '重读盘之后还是这份 run（换了对象的话，攥旧引用的人就写进了孤儿）');
  const fresh = new RunStore(deps.store.path);
  assert.notEqual(await fresh.load(), run, '每次读盘解析出来的都是**新对象**——所以谁都不许攥着旧引用写');

  // 等探针跑完（中间状态可能是"排着/在跑"——重读盘可能把还没落盘的"在跑"读回成"排着"，这是允许的闪烁）。
  // 状态与回收事件是两次落盘（先落任务状态，再落时间线），所以两个都要等到。
  // 三件事都要等到：store 里的状态、时间线事件、以及 worker 抄回调用方那份快照（收尾最后一步）。
  const done = () =>
    deps.store.current()!.tasks[0]!.state === 'ok' &&
    run.tasks[0]!.state === 'ok' &&
    deps.store.current()!.events.some((event) => /任务「A 交互」完成/.test(event.message));
  for (let tick = 0; tick < 500 && !done(); tick += 1) await step(10);

  const settled = deps.store.current()!.tasks[0]!;
  assert.equal(settled.state, 'ok', '探针跑完了就必须在 store 那份 run 里看到"跑成"');
  assert.equal(settled.findingIds.length, 2);
  assert.equal(deps.store.current()!.findings.length, 2, '发现也要落在同一份 run 上');
  assert.equal(deps.store.current()!.evidence.length, 1);
  assert.ok(done(), '时间线要有回收事件');

  // 分派时那份快照只服务于 `wait:true` 的回执：worker 收尾时会把它抄成最终状态（见下一条测试）。
  // 权威状态始终是 store 那份——上面断言的就是它。
  assert.equal(run.tasks[0]!.state, 'ok');
});

test('分派期间 run 被整个换掉（有人重开了一次测试）：不往作废的 run 里派探针，如实说', async () => {
  const fake = fakeSubagents(() => ({ structured: findingsPayload('A') }));
  const deps = dispatchDeps(createRun('旧的一次', { paths: [] }), { subagents: fake.seam });
  const replacement = createRun('新的一次', { paths: [] });
  deps.store.set(replacement);

  const result = await dispatch(deps, { tasks: [{ label: 'A', area: 'a', prompt: 'p' }], wait: true });

  assert.equal(result.started.length, 0, '这份 run 已经作废了，一个探针都不该派');
  assert.match(result.unavailable ?? '', /换掉|重开/);
  assert.equal(replacement.tasks.length, 0, '更不许把任务写进新的那份 run');
  assert.equal(fake.prompts.length, 0);
});

test('wait:true 的回执说的是**结局**：期间有人重读盘也不许停在"running"', async () => {
  const run = createRun('回执', { paths: ['src'] });
  const fake = fakeSubagents(() => ({ structured: findingsPayload('A') }), { delayMs: 30 });
  const deps = dispatchDeps(run, { subagents: fake.seam });
  // 探针在飞的时候，它自己调了 tester_status（= 强制重读盘、换掉 store 里的 run 对象）。
  const dispatchCall = dispatch(deps, { tasks: [{ label: 'A 交互', area: 'a', prompt: '跑 A' }], wait: true });
  await step(5);
  await deps.store.load(true);
  const result = await dispatchCall;

  assert.equal(result.settled[0]!.state, 'ok', '回执必须给结局，而不是分派当时那份快照');
  assert.equal(result.settled[0]!.findingIds.length, 2, '回执里也要有它带回的发现');
  assert.equal(deps.store.current()!.tasks[0]!.state, 'ok');
});
