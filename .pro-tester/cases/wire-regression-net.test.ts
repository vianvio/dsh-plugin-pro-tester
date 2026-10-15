/**
 * 5f250429 那个 bug 的发生地（`?? BROKEN_SEGMENT` 无条件注册、注册后再也不撤下）没有任何回归网：
 * `test/` 下没有一个文件 import 过 `watch-wire.tsx`。这条把三条行为钉住（今天应当是绿的）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] as { id: string; title: string }[] };

function wire(replies: (() => Promise<unknown>)[]) {
  const live: { id: string; label: string }[] = [];
  const bar = {
    register: (item: { id: string; label: string }) => { live.push({ id: item.id, label: item.label }); return () => { live.splice(0, live.length); }; },
    update: () => true,
  };
  const effects: (() => unknown)[] = [];
  const ticks: (() => void)[] = [];
  const real = globalThis.setInterval;
  let at = 0;
  (globalThis as { setInterval: unknown }).setInterval = (fn: () => void) => { ticks.push(fn); return 1 as never; };
  try {
    wireWatch({ ctx: { get: () => bar, effect: (fn: () => unknown) => { effects.push(fn); } } as never, call: (() => replies[Math.min(at++, replies.length - 1)]!()) as never, registerFallback: () => () => undefined });
    effects.forEach((fn) => fn());
  } finally {
    (globalThis as { setInterval: unknown }).setInterval = real;
  }
  return { live, ticks };
}

test('容器已在 + 第一次读失败（还没点过开始修复）：不注册段，更不该挂那段红字', async () => {
  const { live } = wire([async () => { throw new Error('宿主半没有上线（Unknown endpoint）'); }]);
  await flush();
  assert.deepEqual(live, [], '读不到又不是修复中：什么都不该显示');
});

test('段跟着摘要出现：读到修复就注册；摘要没了就撤下', async () => {
  const { live, ticks } = wire([async () => watching, async () => null]);
  await flush();
  assert.deepEqual(live, [{ id: 'pro-tester-fix', label: '修复中' }], '读到修复：段注册上了');
  ticks[0]!();
  await flush();
  assert.deepEqual(live, [], '摘要没了（新一次测试/清单清空）：段要跟着撤下');
});
