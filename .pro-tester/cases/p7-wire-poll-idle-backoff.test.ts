import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

// 仓库自己在 panel/hooks.ts:60 就分档（RUNNING 1500 / IDLE 5000）；这两条轮询没有分档。
// 断言正确行为：一条修复都没有（摘要恒为 null、界面什么都不显示）时不该按 5 秒这一档问。
test('没有修复时轮询应当退到低频', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  let calls = 0;
  const offs: (() => void)[] = [];
  wireWatch({
    ctx: {
      get: () => ({ register: () => () => undefined, update: () => true }), // 容器在：这次轮询有消费者
      effect: (fn: () => unknown) => { const off = fn(); if (typeof off === 'function') offs.push(off as () => void); },
    } as never,
    call: async () => { calls += 1; return null; },
    registerFallback: () => () => undefined,
  });
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.reset();
  for (const off of offs) off();
  assert.ok(calls <= 2, `没有修复时 60 秒问了宿主 ${calls} 次（每 5 秒一次 = 一天 17280 次），应当退到低频`);
});
