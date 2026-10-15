/**
 * 缺口用例（补回归网）：`watch-wire.tsx` 是 5f250429 那个 bug 的**发生地**（`segmentOf(...) ?? BROKEN_SEGMENT`
 * 无条件注册、注册后再也不撤下），但 test/ 下没有一条测试 import 它——回归测试只打了纯映射 `segmentOf`。
 * 这条把当初那条真实路径钉住：容器已在 + 第一次读还没回来（读失败）→ 什么都不显示。
 * 今天它是绿的（修复是对的）；缺的是这张网本身。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('容器已在 + 第一次读失败（还没点过开始修复）→ 不注册段、不挂红字', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const registered: { label: string; tone: string }[] = [];
  const bar = {
    register: (item: { label: string; tone: string }) => { registered.push({ label: item.label, tone: item.tone }); return () => { registered.splice(0, registered.length); }; },
    update: () => true,
  };
  const effects: (() => unknown)[] = [];
  wireWatch({
    ctx: { get: () => bar, effect: (fn: () => unknown) => { effects.push(fn); } } as never,
    call: async () => { throw new Error('宿主半没有上线（Unknown endpoint）'); },
    registerFallback: () => () => undefined,
  });
  effects.forEach((fn) => fn());
  await flush();
  assert.deepEqual(registered, [], '还没开始修复时读不到不是故障：一段红字都不该挂上');
});
