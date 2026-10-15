import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

// 断言正确行为：没有容器时接线层那次读没有任何消费者（paint() 在 watch-wire.tsx:78 早返回），不该每 5 秒问一次。
test('没有容器时不该每 5 秒问一次宿主', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  let calls = 0;
  const offs: (() => void)[] = [];
  wireWatch({
    ctx: { effect: (fn: () => unknown) => { const off = fn(); if (typeof off === 'function') offs.push(off as () => void); } } as never,
    call: async () => { calls += 1; return { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [] }; },
    registerFallback: () => () => undefined, // 真实入口在这里挂兜底芯片（FixWatchItem 自己还有一条 5 秒轮询）
  });
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.reset();
  for (const off of offs) off();
  assert.equal(calls, 1, `没有容器时 60 秒问了宿主 ${calls} 次（结果被 paint() 丢掉），应当只问首帧那一次`);
});
