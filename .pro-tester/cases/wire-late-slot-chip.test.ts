/** 缺口用例：**槽位晚于容器就绪**时兜底芯片不该再挂出来（c68962fe 的口径：任何时刻只有一个东西在显示）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] as { id: string; title: string }[] };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('容器已经接上之后，槽位才就绪：兜底芯片不该出现（会与容器里的段并排两份）', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const bar = { register: () => () => undefined, update: () => true };
  const effects: (() => unknown)[] = [];
  const injects: ((scope: { inputStatusBar: typeof bar; effect: (fn: () => unknown) => void }) => void)[] = [];
  const slotReady: (() => unknown)[] = [];
  let chips = 0;
  const ctx = { get: () => undefined, inject: (_n: string[], cb: never) => { injects.push(cb); }, effect: (fn: () => unknown) => { effects.push(fn); } };
  wireWatch({
    ctx: ctx as never,
    call: async () => watching,
    // 与 src/client.tsx 的 registerFallback 同形：芯片的注册发生在「槽位就绪」回调里
    registerFallback: () => {
      let dispose: (() => void) | undefined;
      slotReady.push(() => { chips += 1; dispose = () => { chips -= 1; }; });
      return () => dispose?.();
    },
  });
  effects.forEach((fn) => fn());
  await flush();
  injects.forEach((fn) => fn({ inputStatusBar: bar, effect: () => undefined })); // 容器先到
  assert.equal(chips, 0, '容器接管了：这时还没有兜底芯片');
  slotReady.forEach((fn) => fn());                                              // 槽位这才就绪
  assert.equal(chips, 0, '容器已经在显示这段进度了，兜底芯片不该再挂出来');
});
