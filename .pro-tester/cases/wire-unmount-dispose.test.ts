/** 缺口用例：容器**已在**时插件卸载 → 我们注册的段要跟着撤下（否则状态条冻结在「修复中」，计时器已经没了）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] as { id: string; title: string }[] };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('容器已在时卸载插件：容器里不该还留着我们的段', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const live: string[] = []; const disposed: string[] = [];
  const bar = {
    register: (item: { id: string; label: string }) => { live.push(item.label); return () => { disposed.push(item.id); live.length = 0; }; },
    update: () => true,
  };
  const effects: (() => unknown)[] = [];
  const ctx = { get: () => bar, effect: (fn: () => unknown) => { effects.push(fn); } };
  wireWatch({ ctx: ctx as never, call: async () => watching, registerFallback: () => () => undefined });
  const cleanups = effects.map((fn) => fn() as () => void); // 轮询起来（这条路上唯一的生命周期钩子）
  await flush();
  assert.deepEqual(live, ['修复中'], '第一轮读到了修复：段注册上了');
  cleanups.forEach((fn) => fn());                            // ← 插件卸载
  assert.deepEqual(disposed, ['pro-tester-fix'], '卸载要走 register 返回的注销函数把段撤下');
  assert.deepEqual(live, [], '状态条上不该留一个不再更新的「修复中」');
});
