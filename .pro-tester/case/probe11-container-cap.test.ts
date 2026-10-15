import test from 'node:test';
import assert from 'node:assert/strict';

test('容器段数满（16）时 register 抛错，不得变成未处理的 Promise 拒绝', async () => {
  const rejections: unknown[] = [];
  process.on('unhandledRejection', (reason) => void rejections.push(reason));
  const items: { id: string }[] = Array.from({ length: 16 }, (_, i) => ({ id: `other-${i}` }));
  const api = {
    register(item: { id: string }): () => void {
      if (!items.some((e) => e.id === item.id) && items.length >= 16) throw new Error('inputStatusBar.register: 段数量已达上限 16');
      items.push(item);
      return () => {};
    },
    update: (): boolean => false,
  };
  const { wireWatch } = await import('../../src/pro-tester/panel/watch-wire.js');
  let stop: (() => void) | undefined;
  wireWatch({
    ctx: { get: () => api, effect: (fn: () => unknown) => void (stop = fn() as () => void), inject: () => {} },
    call: async () => ({ state: 'watching', since: 0, nudges: 0, pending: 1, total: 1, items: [] }),
    registerFallback: () => () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  stop?.();
  assert.deepEqual(rejections.map((reason) => String(reason)), [], '注册失败必须被接住（否则每 5 秒一次未处理拒绝）');
});
