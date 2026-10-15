import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

/** 容器段 API 的替身（语义照 dsh-plugin-status-bar README:131-135）。 */
function fakeBar() {
  const items = new Map<string, any>();
  return { items, register: (i: any) => { items.set(i.id, i); return () => { items.delete(i.id); }; },
    update: (id: string, p: any) => (items.has(id) ? (items.set(id, { ...items.get(id), ...p }), true) : false) };
}
const SUMMARY = { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [{ id: 'f_a', title: 'A' }] };

test('容器在：段注册进容器、兜底一次都没上（接线层的第一个用例）', async () => {
  const bar = fakeBar();
  let fallbackRegistrations = 0;
  let stopPoll: (() => void) | undefined;
  wireWatch({
    ctx: { get: () => bar, inject: () => {}, effect: (fn: () => unknown) => { stopPoll = fn() as () => void; } } as never,
    call: async () => SUMMARY as never,
    registerFallback: () => { fallbackRegistrations += 1; return () => {}; },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  stopPoll?.();
  const items = [...bar.items.values()];
  console.log('BAR=', JSON.stringify(items.map((i: any) => `${i.id}:${i.label} ${i.status}`)), 'FALLBACK=', fallbackRegistrations);
  assert.equal(items.length, 1, '容器在：段要注册进容器');
  assert.equal(items[0].id, 'pro-tester-fix');
  assert.equal(fallbackRegistrations, 0, '容器在：兜底芯片一次都不该注册（同一个位置上不许两份东西）');
});
