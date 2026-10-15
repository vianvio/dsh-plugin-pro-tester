/**
 * 「读失败只在**见过修复**之后才算故障」这条判据，wireWatch 记在**应用级**闭包里
 * （watch-wire.tsx:68 的 seenFix，一个 wireWatch 闭包一个值），而它拿的数据是按**会话**取的
 * （client.tsx:43 的 call 不带 sessionId）。断言**正确行为**：没开始过修复的会话，读失败不是故障。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

test('会话切换：上一次会话见过的修复，让这一次（没开始过修复）的读失败挂上了红字', async () => {
  const effects: (() => unknown)[] = [];
  const timers: (() => void)[] = [];
  const realSetInterval = globalThis.setInterval;
  (globalThis as never as { setInterval: unknown }).setInterval = ((fn: () => void) => {
    timers.push(fn);
    return 0 as never;
  }) as never;
  try {
    let session: 'A' | 'B' = 'A';
    wireWatch({
      ctx: { get: () => undefined, inject: () => undefined, effect: (fn: () => unknown) => effects.push(fn) } as never,
      call: () =>
        session === 'A'
          ? Promise.resolve({ state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] })
          : Promise.reject(new Error('Unknown endpoint: pro-tester/watch')),
      registerFallback: () => () => undefined,
    });
    effects.map((fn) => fn()); // 挂生命周期 → 起轮询（setInterval 已被替身接住）
    const tick = timers[0]!;

    tick(); // 会话 A：读到修复 → wireWatch 自己记下「见过修复」
    await flush();
    session = 'B'; // 切到另一个会话（从没开始过修复），同时宿主半读不到（重启中）
    tick();
    await flush();

    // 兜底芯片那条路的真实渲染：wireWatch 的「见过修复」已经为 true，芯片因此挂红字
    const red = renderToStaticMarkup(
      createElement(FixWatchItem, { call: async () => null, initial: null, initialBroken: 'Unknown endpoint: pro-tester/watch', initialSeenFix: true } as never),
    );
    assert.equal(red, '', '这个会话里从没点过「开始修复」：读失败不该挂红字（判据要按会话，不能按应用）');
  } finally {
    (globalThis as never as { setInterval: unknown }).setInterval = realSetInterval;
  }
});
