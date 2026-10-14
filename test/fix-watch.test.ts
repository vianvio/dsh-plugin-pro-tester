/**
 * **结构化监督状态**（状态栏芯片读的那一份）与它的两条端点。
 *
 * 这一步的目的就是"别让界面解析一句人话"（`why` → `stopReason` + `note`），所以断言全部落在**字段**上：
 * 状态、拦了几次、上限多少、还剩几条、都是哪几条、停下来的原因是什么。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixWatchSummary } from '../src/pro-tester/domain/fix-watch.js';
import { startFixWatch, stopFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { watchHandlers } from '../src/pro-tester/panel-rpc/watch-handlers.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { FixWatchItem } from '../src/pro-tester/panel/watch-item.js';
import { scratchPath } from './helpers/scratch.js';
import { fakeParent } from './helpers/subagents.js';
import { testWebRecipe } from './helpers/web-recipe.js';

function runWith(loop?: ReturnType<typeof startFixWatch>) {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  for (const [id, title, where] of [
    ['f_a', '第一条问题', 'src/a.ts:10'],
    ['f_b', '第二条问题', 'src/b.ts:20'],
    ['f_c', '已经修好的', 'src/c.ts:30'],
  ] as const) {
    run.findings.push({ id, title, kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1', where } as never);
  }
  run.checklist = { results: { f_c: { status: 'fixed', at: 1 } } };
  if (loop) run.fixLoop = loop;
  return run;
}

const call = async (endpoint: 'pro-tester/watch' | 'pro-tester/watch-stop', store: RunStore): Promise<any> =>
  watchHandlers[endpoint]!({ sessionId: 's' } as never, {
    storeFor: () => store,
    subagents: undefined,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    log: () => undefined,
    logWarn: () => undefined,
  } as never);

test('结构化摘要：状态 / 拦了几次 / 上限 / 还剩几条 / 都是哪几条（面板与状态栏读同一份）', () => {
  // 从来没开过监督：没有摘要（状态栏据此不显示芯片）
  assert.equal(fixWatchSummary(runWith()), undefined);

  const watching = runWith(startFixWatch({ at: 100, ignoreMessageId: 'm1' }));
  const summary = fixWatchSummary(watching)!;
  assert.equal(summary.state, 'watching');
  assert.equal(summary.since, 100);
  assert.equal(summary.nudges, 0);
  assert.equal(summary.limit, 20);
  assert.equal(summary.pending, 2, '已修复的那条不算待办');
  assert.equal(summary.total, 3);
  assert.deepEqual(summary.items.map((item) => item.id), ['f_a', 'f_b']);
  assert.equal(summary.items[0]!.where, 'src/a.ts:10', '位置也要给：状态栏点开要能看出是哪一条');
  assert.equal(summary.stopReason, undefined, '还在盯着时没有停止原因');

  const stopped = runWith(stopFixWatch(startFixWatch({ at: 1 }), { reason: 'user-message', note: '用户又说话了' }));
  const stoppedSummary = fixWatchSummary(stopped)!;
  assert.equal(stoppedSummary.state, 'stopped');
  assert.equal(stoppedSummary.stopReason, 'user-message', '停下来的原因是机器可读的，不靠解析一句话');
  assert.equal(stoppedSummary.note, '用户又说话了');
});

test('端点：读回结构化摘要；没有监督回 null；手动停掉记 manual、再停一次如实拒', async () => {
  const store = new RunStore(scratchPath(`watch-${Math.random().toString(36).slice(2)}.json`));
  store.set(runWith());
  assert.equal(await call('pro-tester/watch', store), null, '没有监督：回 null（芯片不显示）');

  store.set(runWith(startFixWatch({ at: 5 })));
  const summary = await call('pro-tester/watch', store);
  assert.equal(summary.state, 'watching');
  assert.equal(summary.pending, 2);

  const afterStop = await call('pro-tester/watch-stop', store);
  assert.equal(afterStop.state, 'stopped');
  assert.equal(afterStop.stopReason, 'manual', '手动停是独立的原因，与"用户又发消息"分得开');
  assert.ok(store.current()!.events.some((event) => event.message.includes('手动停掉了它')), '时间线留痕');

  // 已经停掉的再停一次：如实拒（不假装又停了一次）
  await assert.rejects(() => call('pro-tester/watch-stop', store), /没有正在进行的修复监督/);
});

test('状态栏芯片：没有监督不渲染；盯着时显示"剩 N/M · 拦 K"并把没归宿的条目列出来', () => {
  const watching = fixWatchSummary(runWith(startFixWatch({ at: 1 })))!;
  const html = renderToStaticMarkup(
    createElement(FixWatchItem, { call: async () => watching, initial: watching } as never),
  );
  assert.match(html, /修复监督/);
  assert.match(html, /剩 2\/3 · 拦 0/);

  // 没有监督：什么都不渲染（状态栏是常驻的，不占位）
  const empty = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => null, initial: null } as never));
  assert.equal(empty, '');
});

test('五个停止原因**各自都有真实路径**（不许有"永远不会出现"的值）', async () => {
  const { FIX_LOOP_STOP_REASONS, STOP_REASON_LABEL, MAX_FIX_NUDGES } = await import('../src/pro-tester/domain/fix-loop.js');
  const { onTurnStopping, onUserMessage } = await import('../src/pro-tester/domain/fix-loop.js');

  // 这条测试的由来：用户看到状态栏上的代码问"nudge-limit / disabled / manual 是什么，感觉不会出现"。
  // 查下来 `disabled` 确实永远不会被写进状态（它只是"不适用"的内部标签），所以它被移出了这个联合类型，
  // 换成单独的 skip 判别。这里把"每个值都由哪条路径产生"钉住——将来谁再加一个不可达的值，这条会说话。
  const produced = new Map<string, string>();
  const under = (label: string) => ({ ...runWith(startFixWatch({ at: 1 })), ...label });

  const fromTurn = (run: ReturnType<typeof runWith>, aborted = false) => onTurnStopping(run, { aborted, at: Date.now() });
  const fromMessage = (run: ReturnType<typeof runWith>) => onUserMessage(run, { id: 'm-user', role: 'user', source: { kind: 'user' } });

  // ① user-message：用户在同一个会话里又发了消息
  const userMsg = fromMessage(runWith(startFixWatch({ at: 1 })));
  if (userMsg.kind === 'stop') produced.set(userMsg.reason, 'onUserMessage：用户又发消息');
  // ② interrupted：用户中断了那一轮
  const aborted = fromTurn(runWith(startFixWatch({ at: 1 })), true);
  if (aborted.kind === 'stop') produced.set(aborted.reason, 'onTurnStopping({aborted:true})');
  // ③ all-resolved：每条都有归宿（把待办都写回结论）
  const done = runWith(startFixWatch({ at: 1 }));
  done.checklist = { results: { f_a: { status: 'wontfix', at: 1, note: 'r' }, f_b: { status: 'manual', at: 1, note: 'r' }, f_c: { status: 'fixed', at: 1 } } };
  const finished = fromTurn(done);
  if (finished.kind === 'finish') produced.set(finished.reason, 'onTurnStopping：清单里每条都有归宿');
  // ④ nudge-limit：拦到上限还在拖
  const maxed = runWith({ ...startFixWatch({ at: 1 }), nudges: MAX_FIX_NUDGES });
  const limited = fromTurn(maxed);
  if (limited.kind === 'stop') produced.set(limited.reason, `onTurnStopping：nudges >= ${MAX_FIX_NUDGES}`);
  // ⑤ manual：状态栏芯片上点「停止监督」（走端点，见上一条测试）
  produced.set('manual', 'pro-tester/watch-stop 端点');

  for (const reason of FIX_LOOP_STOP_REASONS) {
    assert.ok(produced.has(reason), `原因 ${reason} 没有任何路径产生它——那就别留在类型里`);
    assert.ok(STOP_REASON_LABEL[reason], `原因 ${reason} 没有人话标签，界面会显示代码`);
  }
  assert.deepEqual([...produced.keys()].sort(), [...FIX_LOOP_STOP_REASONS].sort(), '有路径的原因与类型里的值必须一一对应');
});
