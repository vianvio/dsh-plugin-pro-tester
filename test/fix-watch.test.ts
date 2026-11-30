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

const call = async (endpoint: 'pro-tester/watch', store: RunStore): Promise<any> =>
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
  assert.equal(summary.nudges, 0);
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

test('端点：读回结构化摘要（没有修复时回 null，芯片据此不显示）', async () => {
  const store = new RunStore(scratchPath(`watch-${Math.random().toString(36).slice(2)}.json`));
  store.set(runWith());
  assert.equal(await call('pro-tester/watch', store), null, '没有修复：回 null');

  store.set(runWith(startFixWatch({ at: 5 })));
  const summary = await call('pro-tester/watch', store);
  assert.equal(summary.state, 'watching');
  assert.equal(summary.pending, 2);
  assert.equal(summary.total, 3);
  // 摘要里不带"上限/进展"这类判据：没有次数上限（用户口径：每条一定会有结论，清单只会越来越短）。
  assert.equal(summary.nudges, 0, 'nudges 只是显示用的计数');
});

test('状态栏芯片：没有监督不渲染；盯着时显示"剩 N/M · 拦 K"并把没归宿的条目列出来', () => {
  const watching = fixWatchSummary(runWith(startFixWatch({ at: 1 })))!;
  const html = renderToStaticMarkup(
    createElement(FixWatchItem, { call: async () => watching, initial: watching } as never),
  );
  assert.match(html, /修复中/, '口径是"修复"，不是"监督"（用户只需要知道修复开始了）');
  assert.match(html, /剩 2\/3/);
  assert.doesNotMatch(html, /停止监督/, '没有这个按钮（用户口径：不做这个功能）');

  // 没有监督：什么都不渲染（状态栏是常驻的，不占位）
  const empty = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => null, initial: null } as never));
  assert.equal(empty, '');
});

test('三个终点原因**各自都有真实路径**（不许有"永远不会出现"的值）', async () => {
  const { FIX_LOOP_STOP_REASONS, STOP_REASON_LABEL } = await import('../src/pro-tester/domain/fix-loop.js');
  const { onTurnStopping, onUserMessage } = await import('../src/pro-tester/domain/fix-loop.js');

  // 这条测试的由来：用户看到状态栏上的代码问"nudge-limit / disabled / manual 是什么，感觉不会出现"。
  // 查下来 `disabled` 确实永远不会被写进状态（它只是"不适用"的内部标签），所以它被移出了这个联合类型，
  // 换成单独的 skip 判别。这里把"每个值都由哪条路径产生"钉住——将来谁再加一个不可达的值，这条会说话。
  const produced = new Map<string, string>();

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

  for (const reason of FIX_LOOP_STOP_REASONS) {
    assert.ok(produced.has(reason), `原因 ${reason} 没有任何路径产生它——那就别留在类型里`);
    assert.ok(STOP_REASON_LABEL[reason], `原因 ${reason} 没有人话标签，界面会显示代码`);
  }
  assert.deepEqual([...produced.keys()].sort(), [...FIX_LOOP_STOP_REASONS].sort(), '有路径的原因与类型里的值必须一一对应');
});

test('读不到状态时**如实显示**（不许静默什么都不显示）——"宿主半没重启"不能伪装成"一切正常"', () => {
  // 真教训：用户在 fate-python 会话点了「开始修复」，状态栏什么都没出现——他那次点击发生在重启之前
  // （旧宿主半没有 /watch 端点），而芯片当时对读失败是**静默**的，界面看起来一切正常。
  const html = renderToStaticMarkup(
    createElement(FixWatchItem, { call: async () => null, initial: null, initialBroken: '宿主半没有上线（Unknown endpoint）', initialSeenFix: true } as never),
  );
  assert.match(html, /修复进度读不到/, '**见过修复之后**读失败要说出来');
  assert.match(html, /宿主半没重启/, '并且点出最可能的原因');
  assert.match(html, /Unknown endpoint/, '原因挂在 title 上（排查时看得到原话）');

  // 正常"没有修复"仍然不占位；**没见过修复**时读失败也不占位（那不是故障）
  assert.equal(renderToStaticMarkup(createElement(FixWatchItem, { call: async () => null, initial: null } as never)), '');
  assert.equal(
    renderToStaticMarkup(createElement(FixWatchItem, { call: async () => null, initial: null, initialBroken: '宿主半没有上线' } as never)),
    '',
    '还没点过「开始修复」：读不到不是故障，不显示',
  );
});

test('还没开始修复时，读不到**不是**故障：不显示那一段红字（真踩过：容器上线时挂了一段永久的红字）', async () => {
  const { segmentOf } = await import('../src/pro-tester/panel/watch-segment.js');
  // 没见过修复 + 读失败 → 什么都不显示
  assert.equal(segmentOf(null, '宿主半没有上线', false), undefined);
  // 见过修复之后读失败 → 如实显示（"宿主半没重启"不能伪装成"没有修复"）
  const broken = segmentOf(null, '宿主半没有上线', true) as { label: string; tone: string } | undefined;
  assert.equal(broken?.label, '修复进度读不到');
  assert.equal(broken?.tone, 'fail');
});

test('带会话 id 才有 run：不带就落进 __no-session__ 桶，永远回 null（真 bug 的现场）', async () => {
  // 真 bug（2026-10-16）：状态栏那条路调 `pro-tester/watch` 没带 sessionId，宿主 `stores.for(undefined)`
  // 落到 `__no-session__` 桶——那里永远没有 run，于是永远回 null、段永远不画（面板一直正常，
  // 因为它每个请求都显式带 sessionId）。这条测试把"按会话取 run"这件事钉在端点这一层。
  const { RunStores } = await import('../src/pro-tester/persistence/stores.js');
  const stores = new RunStores({ log: () => undefined });
  const armed = runWith(startFixWatch({ at: 1 }));
  const store = stores.for('session-1');
  store.set(armed);

  const deps = {
    storeFor: (sessionId?: string) => stores.for(sessionId),
    subagents: undefined,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    log: () => undefined,
    logWarn: () => undefined,
  } as never;

  const withSession = (await watchHandlers['pro-tester/watch']!({ sessionId: 'session-1' } as never, deps)) as { state: string } | null;
  assert.equal(withSession?.state, 'watching', '带上会话 id：读得到那一份 run');

  const withoutSession = await watchHandlers['pro-tester/watch']!({} as never, deps);
  assert.equal(withoutSession, null, '不带会话 id：落到 __no-session__ 桶 → null（段不会画）');
});

test('FixWatchMenu 与 FixWatchItem 展开：stopped 且 pending>0 不许误报「都已经有结论了」', async () => {
  const { FixWatchMenu } = await import('../src/pro-tester/panel/watch-menu.js');
  const noop = async () => null;
  const watching = fixWatchSummary(runWith(startFixWatch({ at: 1 })))!;
  const stoppedPending = { ...watching, state: 'stopped' as const, note: '已暂停（用户中断）' };
  const finished = { ...watching, state: 'finished' as const, pending: 0, items: [], note: '全部有结论' };
  const emptyList = { ...watching, state: 'stopped' as const, pending: 0, total: 0, items: [] };

  // watching + pending > 0
  const menuWatching = renderToStaticMarkup(createElement(FixWatchMenu, { call: noop, initial: watching }));
  assert.match(menuWatching, /还没结论的 2 条/);
  assert.match(menuWatching, /f_a/);
  assert.doesNotMatch(menuWatching, /都已经有结论了/);

  // stopped + pending > 0：绝不能误报「都已经有结论了」
  const menuStopped = renderToStaticMarkup(createElement(FixWatchMenu, { call: noop, initial: stoppedPending }));
  assert.match(menuStopped, /修复监督已暂停，还有 2 条未写回归宿/);
  assert.match(menuStopped, /f_a/);
  assert.doesNotMatch(menuStopped, /都已经有结论了/);

  // pending === 0 且 total > 0
  const menuDone = renderToStaticMarkup(createElement(FixWatchMenu, { call: noop, initial: finished }));
  assert.match(menuDone, /清单里 3 条都已经有结论了/);

  // total === 0 / loading / error
  assert.match(renderToStaticMarkup(createElement(FixWatchMenu, { call: noop, initial: emptyList })), /还没有待修复清单/);
  assert.match(renderToStaticMarkup(createElement(FixWatchMenu, { call: noop, initial: null })), /正在读/);
  assert.match(renderToStaticMarkup(createElement(FixWatchMenu, { call: noop, initialError: 'RPC 不可用' })), /读不到修复进度：RPC 不可用/);

  // FixWatchItem 展开与 finished 态不重复渲染「修复完成 修复完成」
  const chipOpen = renderToStaticMarkup(createElement(FixWatchItem, { call: noop, initial: stoppedPending, initialOpen: true }));
  assert.match(chipOpen, /修复监督已暂停，还有 2 条未写回归宿/);
  const chipDone = renderToStaticMarkup(createElement(FixWatchItem, { call: noop, initial: finished }));
  assert.equal((chipDone.match(/修复完成/g) ?? []).length, 1, '修复完成文案只出现一次，不重复拼接');
});
