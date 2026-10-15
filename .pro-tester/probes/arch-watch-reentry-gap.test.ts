/**
 * 兜底芯片的注销是**一次性**的：容器一上线就 dispose（watch-wire.tsx:94-100），而
 * 「容器还在、但容器里没有任何段」的时段没有任何东西显示（挂载时还没开始修复 = 最常见的启动态）。
 * 断言**正确行为**：容器在、但这次会话还没开始修复时，用户仍然看得见入口（自己的芯片兜底）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

test('容器在、这次会话还没开始修复：兜底芯片不该被永久撤掉（现在什么都不显示）', async () => {
  const effects: (() => unknown)[] = [];
  const realSetInterval = globalThis.setInterval;
  (globalThis as never as { setInterval: unknown }).setInterval = ((fn: () => void) => {
    void fn;
    return 0 as never;
  }) as never;
  try {
    let fallbackDisposed = false;
    const registered: string[] = [];
    const container = {
      register: (item: { id: string }) => {
        registered.push(item.id);
        return () => undefined;
      },
      update: () => true,
    };
    // 容器已经在线（apply 那一刻它在），宿主还没开始修复 → 读回 null
    wireWatch({
      ctx: { get: () => container, inject: () => undefined, effect: (fn: () => unknown) => effects.push(fn) } as never,
      call: async () => null,
      registerFallback: () => () => { fallbackDisposed = true; },
    });
    effects.map((fn) => fn()); // 起轮询 + 立即 sync
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(fallbackDisposed, true, '容器上线时撤掉兜底是设计（同一时刻只有一个东西）');
    assert.deepEqual(registered, [], '还没开始修复：容器里不该有段（这是对的）');
    // 于是这一刻两块地方都没有东西：用户看不到自己的入口
    assert.ok(registered.length > 0 || !fallbackDisposed, '既没有段、兜底又被撤掉 → 这条链路整个不可见（读不到进度也点不开）');
  } finally {
    (globalThis as never as { setInterval: unknown }).setInterval = realSetInterval;
  }
});
