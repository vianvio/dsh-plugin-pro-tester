import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

// 断言正确行为：setInterval 不会等在飞的那次；MDN 的轮询指南要求改成自排程 setTimeout。
test('宿主卡住时不该把并发 RPC 越堆越多', () => {
  mock.timers.enable({ apis: ['setInterval'] });
  let inflight = 0;
  let maxInflight = 0;
  const offs: (() => void)[] = [];
  wireWatch({
    ctx: {
      get: () => ({ register: () => () => undefined, update: () => true }),
      effect: (fn: () => unknown) => { const off = fn(); if (typeof off === 'function') offs.push(off as () => void); },
    } as never,
    call: () => { inflight += 1; maxInflight = Math.max(maxInflight, inflight); return new Promise(() => undefined); },
    registerFallback: () => () => undefined,
  });
  mock.timers.tick(60_000);
  mock.timers.reset();
  for (const off of offs) off();
  assert.equal(maxInflight, 1, `同时在飞的 RPC 最多 1 条；实测 60 秒堆到 ${maxInflight} 条`);
});
