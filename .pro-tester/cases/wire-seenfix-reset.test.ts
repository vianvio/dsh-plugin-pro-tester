/** 缺口用例：修复**已经结束**（上一轮读到 null）之后读失败，不该再挂那段红字（`seenFix` 一旦为真就再也不复位）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] as { id: string; title: string }[] };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('修复完成后宿主读不到：不是故障，不该挂「修复进度读不到」', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const shown: { label: string; tone: string }[] = [];
  const bar = {
    register: (item: { label: string; tone: string }) => { shown.push({ label: item.label, tone: item.tone }); return () => { shown.length = 0; }; },
    update: (_id: string, patch: { label?: string; tone?: string }) => { Object.assign(shown[0] ?? {}, patch); return true; },
  };
  const effects: (() => unknown)[] = [];
  const replies: (() => unknown)[] = [() => watching, () => null, () => { throw new Error('宿主半没有上线（Unknown endpoint）'); }];
  let at = 0;
  wireWatch({ ctx: { get: () => bar, effect: (fn: () => unknown) => { effects.push(fn); } } as never, call: async () => replies[Math.min(at++, replies.length - 1)]!(), registerFallback: () => () => undefined });
  effects.forEach((fn) => fn());
  await flush();
  t.mock.timers.tick(5000); // 第二轮：修复完成，摘要读回 null，段撤下
  await flush();
  assert.deepEqual(shown, [], '修复结束了：状态条上什么都没有（这一轮是对的）');
  t.mock.timers.tick(5000); // 第三轮：宿主读不到了，而这次会话「见过修复」——于是红字又挂上来
  await flush();
  assert.deepEqual(shown, [], '上一轮已经读到「没有修复在进行」，读不到就不该再说「修复进度读不到」');
});
