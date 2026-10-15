import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

function fakeBar() {
  const items = new Map<string, any>();
  return {
    items,
    register(item: any) { items.set(item.id, item); return () => { items.delete(item.id); }; },
    update(id: string, patch: any) { if (!items.has(id)) return false; items.set(id, { ...items.get(id), ...patch }); return true; },
  };
}
const SUMMARY = { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [{ id: 'f_a', title: 'A' }] };

test('容器换了实例（重新 apply）：update 回 false = 它不在新容器里，要补注册', async () => {
  const bar1 = fakeBar();
  let stopPoll: (() => void) | undefined;
  const wire = wireWatch({
    ctx: { get: () => bar1, inject: () => {}, effect: (fn: () => unknown) => { stopPoll = fn() as () => void; } } as never,
    call: async () => SUMMARY as never,
    registerFallback: () => () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const bar2 = fakeBar();
  wire.attachToContainer(bar2 as never); // 服务重新 provide 时 inject 回调走的就是这条路
  stopPoll?.();
  console.log('BAR1=', bar1.items.size, 'BAR2=', bar2.items.size, 'UPDATE_UNKNOWN=', bar2.update('pro-tester-fix', {}));
  assert.equal(bar1.items.size, 1, '第一个容器里注册过段');
  assert.equal(bar2.items.size, 1, '新容器里要补注册（update 返回 false 就是「它不在里面」）');
});
