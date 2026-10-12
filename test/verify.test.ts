/**
 * 「校验完成情况」的分批自动接续：**点一次，把待检查项复核到底**。
 *
 * 真事故：这一页从前每次只派 6 条就收工，用户点了以后"只校验了一部分，还剩下很多没做就停下了"。
 * 这里钉住的就是那条规矩——**分批只是资源节奏，不是交付节奏**：
 *
 * * 批与批自动接续（`dispatch()` 交出来的 `background` 一落定，下一批接着出）；
 * * 同一个 run 不重复派（再点一次只回 `alreadyRunning`）；
 * * 复核任务挂了的那条不无限重派——它仍是待检查，再点一次才能重试；
 * * 每一次停下都在 run 的时间线里说得清（派不出去的原因、还剩几条）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { scratchPath } from './helpers/scratch.js';
import { checkPayload, fakeParent, fakeSubagents } from './helpers/subagents.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { openChecks, checklistOf } from '../src/pro-tester/domain/checklist.js';
import { recordFinding, settleTask } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { verifyChecks } from '../src/pro-tester/dispatch/verify.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import type { ProbeStartDeps } from '../src/pro-tester/dispatch/start.js';
import type { Run } from '../src/pro-tester/domain/types.js';
import { testWebRecipe } from './helpers/web-recipe.js';

/** 一个真 RunStore + 一副假子代理：`respond` 拿到子代理的提示词，按内容作答。 */
function verifyDeps(name: string, respond: (prompt: string) => unknown) {
  const store = new RunStore(scratchPath(`verify-${name}.json`));
  const fake = fakeSubagents(({ prompt }) => ({ structured: respond(prompt) }));
  const deps: ProbeStartDeps = { store, subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal, webRecipe: testWebRecipe, log: () => undefined };
  return { store, fake, deps };
}

/** 一份"有 N 条待检查项"的 run。 */
function runWithFindings(name: string, count: number, store: RunStore): Run {
  const run = EMPTY_RUN(`run_${name}`, '校验到底', { paths: ['src'], mode: 'describe', targets: [] });
  for (let index = 0; index < count; index += 1) {
    recordFinding(run, {
      title: `第 ${index + 1} 条问题`,
      kind: 'bug',
      severity: 'major',
      area: 'src',
      cause: '条件写反',
      source: 'host',
      evidence: { command: `echo ${index}`, output: `${index}`, exitCode: 0 },
    });
  }
  store.set(run);
  return run;
}

/** 等后台接续把清单跑空（最多 ~6 秒）：任务建出来 ≠ 落定，等的是"没有待检查项了"。 */
async function waitForChecks(store: RunStore, expected: number): Promise<void> {
  for (let tick = 0; tick < 600; tick += 1) {
    const run = store.current()!;
    if (run.tasks.filter((task) => task.checkOf).length >= expected && openChecks(run).length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('点一次校验 = 复核到底：5 条待检查、每批 2 条 → 3 批自动派完，每条都落上结论', async () => {
  const { store, deps } = verifyDeps('all', (prompt) => checkPayload(prompt));
  const run = runWithFindings('all', 5, store);
  const ids = run.findings.map((finding) => finding.id);

  const outcome = await verifyChecks(deps, run.id, { batch: 2, wait: true });
  assert.equal(outcome.batches, 3, '5 条、每批 2 条 → 3 批（不是只派第一批）');
  assert.equal(outcome.dispatched, 5);
  assert.equal(outcome.remaining, 0);

  const live = store.current()!;
  assert.equal(openChecks(live).length, 0, '全部复核过：清单里没有待检查项了');
  const checks = live.tasks.filter((task) => task.checkOf);
  assert.equal(checks.length, 5, '每条恰好一个复核任务——不重派');
  assert.deepEqual([...new Set(checks.map((task) => task.checkOf))].sort(), [...ids].sort());
  assert.ok(checks.every((task) => task.state === 'ok'), '复核任务都跑成了');
  assert.ok(ids.every((id) => live.checklist?.results?.[id]?.status === 'fixed'), '每条的结论都写进了清单');

  // 时间线把"分了几批、是不是派完了"说清楚：面板与报告读的是同一份 run。
  const messages = live.events.map((event) => event.message);
  assert.equal(messages.filter((message) => message.startsWith('复核分批：')).length, 3);
  assert.ok(messages.some((message) => /复核派发结束：共 5 条（3 批），全部派出去了/.test(message)), messages.join('\n'));
});

test('面板那条路：第一批派完就返回，剩下的在后台自动接着派（不用再点）', async () => {
  const { store, deps } = verifyDeps('background', (prompt) => checkPayload(prompt));
  const run = runWithFindings('background', 5, store);

  const first = await verifyChecks(deps, run.id, { batch: 2 });
  assert.equal(first.batches, 1);
  assert.equal(first.dispatched, 2);
  assert.equal(first.remaining, 3, '还剩 3 条没派——回执里要说得出来');

  await waitForChecks(store, 5);
  assert.equal(store.current()!.tasks.filter((task) => task.checkOf).length, 5, '后台把剩下的 3 条接着派完了');
  assert.equal(openChecks(store.current()!).length, 0);
});

test('已经在校验时再点一次：只回 alreadyRunning，不重复派', async () => {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store = new RunStore(scratchPath('verify-dup.json'));
  const fake = fakeSubagents(({ prompt }) => ({ structured: checkPayload(prompt) }), { until: gate });
  const deps: ProbeStartDeps = { store, subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal, webRecipe: testWebRecipe, log: () => undefined };
  const run = runWithFindings('dup', 3, store);

  const first = await verifyChecks(deps, run.id, { batch: 2 });
  assert.equal(first.dispatched, 2);
  // 在飞的这两条要能在清单里被认出来：面板的逐条 loading 读的就是 `checking`（不是面板自己推）。
  assert.deepEqual(
    checklistOf(store.current()!)
      .filter((item) => item.checking)
      .map((item) => item.finding.id),
    run.findings.slice(0, 2).map((finding) => finding.id),
    '派出去了但还没落定的那两条要亮着',
  );
  assert.equal(checklistOf(store.current()!).every((item) => item.status === 'open'), true, '在跑 ≠ 有结论');

  const second = await verifyChecks(deps, run.id, { batch: 2 });
  assert.equal(second.alreadyRunning, true, '第二次点击只是"知道它还在跑"');
  assert.equal(second.dispatched, 0);
  assert.equal(store.current()!.tasks.filter((task) => task.checkOf).length, 2, '同一件事不许派两遍');

  release();
  await waitForChecks(store, 3);
  assert.equal(store.current()!.tasks.filter((task) => task.checkOf).length, 3, '放行之后剩下的 1 条照样自动接续');
  assert.equal(openChecks(store.current()!).length, 0);
  assert.equal(checklistOf(store.current()!).filter((item) => item.checking).length, 0, '都落定了：没有哪条还在亮着');
});

test('一轮校验名存实亡时不再扣着 alreadyRunning：没有在飞任务、也很久没新批次 → 放掉它，重开一轮', async () => {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store = new RunStore(scratchPath('verify-stale.json'));
  const fake = fakeSubagents(({ prompt }) => ({ structured: checkPayload(prompt) }), { until: gate });
  const deps: ProbeStartDeps = { store, subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal, webRecipe: testWebRecipe, log: () => undefined };
  const run = runWithFindings('stale', 2, store);

  const first = await verifyChecks(deps, run.id, { batch: 1 });
  assert.equal(first.dispatched, 1);
  const inFlight = store.current()!.tasks.find((task) => task.checkOf)!;
  assert.equal(inFlight.state, 'running', '子代理没回话：任务一直"在跑"');
  assert.equal((await verifyChecks(deps, run.id, { batch: 1 })).alreadyRunning, true, '真的还在飞：如实说已经在校验');

  // 那条子代理永远不会回话，而任务已经被别处结算掉了（宿主重启后的遗留清理、外部取消……）：
  // 这一轮其实已经没有任何在飞的东西，不能再把它永远扣在 alreadyRunning 上（真事故的形状：
  // 一轮校验没有任何释放者）。
  settleTask(store.current()!, inFlight, { state: 'aborted', error: '宿主重启' });
  const again = await verifyChecks(deps, run.id, { batch: 1, staleAfterMs: 0 });
  assert.equal(again.alreadyRunning, undefined, '名存实亡的那一轮要被放掉');
  assert.equal(again.dispatched, 1, '放掉之后照常开新的一轮：剩下那条派出去');
  assert.ok(
    store.current()!.events.some((event) => /已放掉它，这次点击重新开一轮/.test(event.message)),
    '放掉这件事要留痕（谁都不想被一个看不见的锁扣住）',
  );
  release();
});

test('修完之后再点校验：**仍未修复**的那几条也要被重新复核（不是只认待检查）', async () => {
  const { store, deps } = verifyDeps('unfixed', (prompt) => checkPayload(prompt));
  const run = runWithFindings('unfixed', 2, store);
  // 两条都已有结论：一条"仍未修复"，一条"已修复"。
  run.checklist = { results: { [run.findings[0]!.id]: { status: 'unfixed', at: 1, note: '还在' }, [run.findings[1]!.id]: { status: 'fixed', at: 2 } } };

  const outcome = await verifyChecks(deps, run.id, { wait: true });
  assert.equal(outcome.dispatched, 1, '只有"仍未修复"那条要重跑：已修复的不打扰');
  const checked = store.current()!.tasks.find((task) => task.checkOf === run.findings[0]!.id);
  assert.equal(checked?.state, 'ok', '复核任务真的派出去了');
  assert.equal(store.current()!.checklist?.results?.[run.findings[0]!.id]?.status, 'fixed', '复核结论覆盖旧结论（这次验成"已修复"）');
  assert.equal(store.current()!.tasks.some((task) => task.checkOf === run.findings[1]!.id), false, '已修复的那条不重跑');
});

test('派不出去：如实停下——原因与"还剩几条"都写进时间线，清单一条不动', async () => {
  const store = new RunStore(scratchPath('verify-unavailable.json'));
  const run = runWithFindings('unavailable', 3, store);
  const deps: ProbeStartDeps = { store, subagents: undefined, parent: fakeParent(), signal: new AbortController().signal, webRecipe: testWebRecipe, log: () => undefined };

  const outcome = await verifyChecks(deps, run.id, {});
  assert.equal(outcome.dispatched, 0);
  assert.match(outcome.unavailable ?? '', /subagents/, '原因要说清是"没有子代理服务"');
  const messages = store.current()!.events.map((event) => event.message);
  assert.ok(messages.some((message) => message.startsWith('复核没派完：')), messages.join('\n'));
  assert.equal(openChecks(store.current()!).length, 3, '没派出去就还是待检查，不能凭空变成已复核');
});

test('复核任务挂了的那条不无限重派：仍是待检查，收尾说清"再点一次可以重试"', async () => {
  const store = new RunStore(scratchPath('verify-failed-check.json'));
  const fake = fakeSubagents(({ prompt }) => (prompt.includes('第 1 条问题') ? { error: '复核子代理挂了' } : { structured: checkPayload(prompt) }));
  const deps: ProbeStartDeps = { store, subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal, webRecipe: testWebRecipe, log: () => undefined };
  const run = runWithFindings('failed', 2, store);

  const outcome = await verifyChecks(deps, run.id, { batch: 1, wait: true });
  assert.equal(outcome.batches, 2, '两个批次都派了：挂掉的那条没有再派第三批');
  const live = store.current()!;
  assert.equal(openChecks(live).length, 1, '挂掉的那条仍是待检查（没有结论，就不假装验过）');
  const failedItem = checklistOf(live).find((item) => item.checkFailed);
  assert.ok(failedItem, '没跑成的那条要在清单上说得出来（面板据此标"核验没跑成"）');
  assert.equal(failedItem.checking, undefined, '已经不跑了：不能一直亮着');
  assert.equal(failedItem.status, 'open');
  assert.ok(
    live.events.some((event) => /还有 1 条仍是待检查（复核任务失败）——再点一次/.test(event.message)),
    live.events.map((event) => event.message).join('\n'),
  );
});

test('面板端点：回执说清"先派了几条、还剩几条会自动接着派"，跑完再点就如实说没得可复核', async () => {
  const store = new RunStore(scratchPath('verify-endpoint.json'));
  const fake = fakeSubagents(({ prompt }) => ({ structured: checkPayload(prompt) }));
  const panelDeps = { store, storeFor: () => store, subagents: fake.seam, webRecipe: testWebRecipe, log: () => undefined, notifyMainSession: () => ({ ok: true as const }), resolveParent: () => fakeParent() };
  runWithFindings('endpoint', 8, store);

  const reply = await handlePanelEndpoint('pro-tester/verify', {}, panelDeps);
  assert.equal(reply.ok, true, reply.error?.message ?? '');
  const value = reply.value as { dispatched: number; remaining: number; alreadyRunning: boolean };
  assert.equal(value.dispatched, 6, '默认每批 6 条');
  assert.equal(value.remaining, 2, '还剩 2 条：面板要把这件事说出来，并说明会自动接着派');
  assert.equal(value.alreadyRunning, false);

  await waitForChecks(store, 8);
  assert.equal(openChecks(store.current()!).length, 0);

  const again = await handlePanelEndpoint('pro-tester/verify', {}, panelDeps);
  // 复核全部落定与"注销那一轮校验"之间有极短的一段窗口：这期间再点只会回 alreadyRunning（不重复派，
  // 但也不算"没得可复核"）。等它收尾，再点就必须如实回绝。
  let last = again;
  for (let tick = 0; tick < 300 && last.ok; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    last = await handlePanelEndpoint('pro-tester/verify', {}, panelDeps);
  }
  assert.equal(last.ok, false, '全复核过了：再点要如实回绝，而不是假装派了');
  assert.match(last.error?.message ?? '', /没有要复核的条目/);
});
