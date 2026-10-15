import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

// 容器（dsh-plugin-status-bar）的 update 只要 id 命中就 emit（client.js:163），订阅回调里 setItems(bar.list())
// 传的是新数组（client.js:280）→ React 的 bailout 用 Object.is，必然不等 → 整条状态条重渲染。
// 断言正确行为：内容没变就不该调 update。
test('摘要没变时不该再 update 段', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  let updates = 0;
  let unchanged = 0;
  let painted = '';
  const offs: (() => void)[] = [];
  const item = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [{ id: 'f_a', title: 'a' }] };
  wireWatch({
    ctx: {
      get: () => ({
        register: (value: unknown) => { painted = JSON.stringify(value); return () => undefined; },
        update: (_id: string, patch: unknown) => {
          updates += 1;
          const now = JSON.stringify({ ...(JSON.parse(painted) as object), ...(patch as object) });
          if (now === painted) unchanged += 1;
          painted = now;
          return true;
        },
      }),
      effect: (fn: () => unknown) => { const off = fn(); if (typeof off === 'function') offs.push(off as () => void); },
    } as never,
    call: async () => ({ ...item }),
    registerFallback: () => () => undefined,
  });
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.reset();
  for (const off of offs) off();
  assert.equal(unchanged, 0, `60 秒里 ${updates} 次 update，其中 ${unchanged} 次内容与上一次完全相同（每次都会让容器 emit 一次）`);
});
