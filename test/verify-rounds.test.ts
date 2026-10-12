/**
 * 校验的**轮次语义**：一轮被放掉之后不许复活、子代理不回话也不能把 run 扣死。
 *
 * 从 `verify.test.ts` 拆出来的：那一条文件管"分批派到底"，这里管"同一份 run 上多轮之间的所有权"——
 * 两块都是真事故（#3 旧轮复活重复派、#9 被 alreadyRunning 永久扣死）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { scratchPath } from './helpers/scratch.js';
import { checkPayload, fakeParent, fakeSubagents } from './helpers/subagents.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { recordFinding, settleTask } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { verifyChecks, sweepVerifyJobs, VERIFY_JOB_MAX_AGE_MS } from '../src/pro-tester/dispatch/verify.js';
import type { ProbeStartDeps } from '../src/pro-tester/dispatch/start.js';
import type { Run } from '../src/pro-tester/domain/types.js';
import { testWebRecipe } from './helpers/web-recipe.js';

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

test('被放掉的那一轮不许复活：不再派、也不动新一轮的槽位（真发现 #3）', async () => {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store = new RunStore(scratchPath('verify-no-revive.json'));
  const fake = fakeSubagents(({ prompt }) => ({ structured: checkPayload(prompt) }), { until: gate });
  const deps: ProbeStartDeps = { store, subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal, webRecipe: testWebRecipe, log: () => undefined };
  const run = runWithFindings('no-revive', 2, store);

  // 第 1 轮：派出 1 条，子代理被闸门扣住（它一直"在跑"）。
  await verifyChecks(deps, run.id, { batch: 1 });
  const hung = store.current()!.tasks.find((task) => task.checkOf === run.findings[0]!.id)!;
  assert.equal(hung.state, 'running');

  // 第 2 轮把它放掉并接手：在飞的那条（finding1）不重派，剩下那条（finding2）派出去。
  const second = await verifyChecks(deps, run.id, { batch: 1, staleAfterMs: 0 });
  assert.equal(second.dispatched, 1, '新一轮派的是剩下那条');
  assert.equal(store.current()!.tasks.filter((task) => task.checkOf === run.findings[0]!.id).length, 1, '在飞的条目不许再派一遍');
  assert.equal((await verifyChecks(deps, run.id, { batch: 1 })).alreadyRunning, true, '现在是第 2 轮在跑：如实回 alreadyRunning');

  // 放行闸门：第 1 轮醒过来——它**不许**再派任何东西，也不许把第 2 轮的槽位删掉。
  release();
  for (let tick = 0; tick < 200 && store.current()!.tasks.filter((task) => task.checkOf).length < 2; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const tasks = store.current()!.tasks.filter((task) => task.checkOf);
  assert.equal(tasks.length, 2, '两条发现各一个复核任务——放掉的那一轮没有再派');
  assert.equal(tasks.filter((task) => task.checkOf === run.findings[0]!.id).length, 1);
  assert.equal(tasks.filter((task) => task.checkOf === run.findings[1]!.id).length, 1);
  assert.equal((await verifyChecks(deps, run.id, { batch: 1 })).alreadyRunning, true, '槽位还是第 2 轮的（没被旧轮的收尾删掉）');
});

test('子代理永远不回话：到期后照样能放掉那一轮，剩下的条目继续派（真发现 #9）', async () => {
  const never = new Promise<void>(() => undefined); // 永不落定
  const store = new RunStore(scratchPath('verify-hung.json'));
  const fake = fakeSubagents(() => ({ structured: {} }), { until: never });
  const deps: ProbeStartDeps = { store, subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal, webRecipe: testWebRecipe, log: () => undefined };
  const run = runWithFindings('hung', 3, store);

  const first = await verifyChecks(deps, run.id, { batch: 1 });
  assert.equal(first.dispatched, 1);
  assert.equal((await verifyChecks(deps, run.id, { batch: 1 })).alreadyRunning, true, '刚派过：还算在跑');

  // 到期（这里把阈值设成 0）之后必须能放掉——不能因为"任务一直 running"就把这份 run 永久扣死。
  const later = await verifyChecks(deps, run.id, { batch: 1, staleAfterMs: 0 });
  assert.equal(later.dispatched, 1, '放掉之后剩下的条目继续派');
  assert.equal(later.remaining, 1, '还剩最后一条没派');
  assert.ok(
    store.current()!.events.some((event) => /已放掉它，这次点击重新开一轮/.test(event.message)),
    '放掉这件事要留痕',
  );
});

test('槽位有定时兜底：一轮卡死的复核不会永远占着 alreadyRunning（真发现 f_8c5738c0）', async () => {
  const never = new Promise<void>(() => undefined); // 子代理永不回话
  const store = new RunStore(scratchPath('verify-sweep.json'));
  const fake = fakeSubagents(() => ({ structured: {} }), { until: never });
  const deps: ProbeStartDeps = { store, subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal, webRecipe: testWebRecipe, log: () => undefined };
  const run = runWithFindings('sweep', 2, store);

  const first = await verifyChecks(deps, run.id, { batch: 1 });
  assert.equal(first.dispatched, 1);
  assert.equal((await verifyChecks(deps, run.id, { batch: 1 })).alreadyRunning, true, '真的还在跑：如实回 alreadyRunning');

  // 定时兜底（`sweepVerifyJobs`）：超龄的槽位被释放，下一次点击不再被 alreadyRunning 扣住。
  assert.equal(VERIFY_JOB_MAX_AGE_MS > 0, true);
  const swept = sweepVerifyJobs(0);
  assert.ok(swept.includes(run.id), `超龄的槽位要被释放：${swept.join('、')}`);
  const again = await verifyChecks(deps, run.id, { batch: 1 });
  assert.equal(again.alreadyRunning, undefined, '释放之后能重新开一轮（不需要有人先点一次来"唤醒"清理）');
  assert.equal(again.dispatched, 1, '剩下那条照样派得出去');
});

test('放掉上一轮时那条说明没落进 run：要留一行日志（真发现 f_4a29193f）', async () => {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const logs: { message: string; data?: Record<string, unknown> }[] = [];
  const store = new RunStore(scratchPath('verify-log-failure.json'));
  const fake = fakeSubagents(({ prompt }) => ({ structured: checkPayload(prompt) }), { until: gate });
  const deps: ProbeStartDeps = {
    store,
    subagents: fake.seam,
    parent: fakeParent(),
    signal: new AbortController().signal,
    webRecipe: testWebRecipe,
    log: (message, data) => logs.push({ message, ...(data ? { data } : {}) }),
  };
  const run = runWithFindings('log-failure', 2, store);

  // 第 1 轮派 1 条，子代理被闸门扣住；把任务结算掉，于是这一轮"名存实亡"。
  await verifyChecks(deps, run.id, { batch: 1 });
  const inFlight = store.current()!.tasks.find((task) => task.checkOf)!;
  settleTask(store.current()!, inFlight, { state: 'aborted', error: '宿主重启' });

  // 放掉那一轮时要写一条说明进 run；这里让那次 mutate 失败——日志必须留下这一行。
  let failNext = true;
  const failing = new Proxy(store, {
    get(target, prop) {
      if (prop === 'mutate') {
        return async (change: (current: Run) => unknown) => {
          if (failNext) {
            failNext = false;
            throw new Error('磁盘满了');
          }
          return target.mutate(change);
        };
      }
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as RunStore;

  const again = await verifyChecks({ ...deps, store: failing }, run.id, { batch: 1, staleAfterMs: 0 });
  assert.equal(again.alreadyRunning, undefined, '照样放掉那一轮');
  const failedNote = logs.find((line) => line.message === '放掉上一轮校验时，那条说明没落进 run');
  assert.ok(failedNote, `这条失败必须留痕：${logs.map((line) => line.message).join('、')}`);
  assert.equal(failedNote.data?.runId, run.id);
  assert.equal(failedNote.data?.error, '磁盘满了');
  release();
});
