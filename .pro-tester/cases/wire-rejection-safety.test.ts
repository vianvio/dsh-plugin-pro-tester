/** 容器 register 抛错（段满 16）时，接线不该把它漏成未处理的 Promise 拒绝。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('容器 register 抛错：这一抛要被接线吃掉，不能每 5 秒一次未处理拒绝', async () => {
  const seen: string[] = [];
  const onRejection = (reason: unknown) => seen.push(reason instanceof Error ? reason.message : String(reason));
  process.on('unhandledRejection', onRejection);
  const real = globalThis.setInterval;
  const effects: (() => unknown)[] = [];
  (globalThis as { setInterval: unknown }).setInterval = () => 1 as never;
  try {
    wireWatch({
      ctx: {
        get: () => ({ register: () => { throw new Error('inputStatusBar.register: 段数量已达上限 16'); }, update: () => true }),
        effect: (fn: () => unknown) => { effects.push(fn); },
      } as never,
      call: async () => ({ state: 'watching', since: 1, nudges: 0, pending: 1, total: 1, items: [] }),
      registerFallback: () => () => undefined,
    });
    effects.forEach((fn) => fn());
    await flush();
    await flush();
  } finally {
    (globalThis as { setInterval: unknown }).setInterval = real;
    process.off('unhandledRejection', onRejection);
  }
  assert.deepEqual(seen, [], '容器抛的异常必须被接线吃掉（不然每 5 秒一次未处理拒绝）');
});
