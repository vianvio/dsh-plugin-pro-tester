/**
 * 探针 5 的用例：**读失败在两种真实时序下都不显示**（"不许静默"这条口径没落地）。
 *
 * 时序①（更新后没重启宿主半 = 客户端半新、宿主半旧，端点还不认）：一次都没读成功 → 什么都不显示。
 * 时序②（修到一半宿主半重启）：读到过修复 → 之后再读不到 → 继续显示旧的「修复中 剩 2/3」。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] as { id: string; title: string }[] };

function wire(call: () => Promise<unknown>) {
  const shown: { id: string; label: string; status: string; tone: string }[] = [];
  const bar = {
    register: (item: { id: string; label: string; status: string; tone: string }) => { shown.push({ ...item }); return () => { shown.splice(0, shown.length); }; },
    update: (id: string, patch: { label?: string; status?: string; tone?: string }) => { if (shown[0]) Object.assign(shown[0], patch); return true; },
  };
  const ticks: (() => void)[] = [];
  const effects: (() => unknown)[] = [];
  const real = globalThis.setInterval;
  (globalThis as { setInterval: unknown }).setInterval = (fn: () => void) => { ticks.push(fn); return 1 as never; };
  try {
    wireWatch({
      ctx: { get: () => bar, effect: (fn: () => unknown) => { effects.push(fn); } } as never,
      call: call as never,
      registerFallback: () => () => undefined,
    });
    effects.forEach((fn) => fn());   // 计时器在替身装着时起来，别留真 interval 拽住进程
  } finally {
    (globalThis as { setInterval: unknown }).setInterval = real;
  }
  return { shown, ticks };
}

test('时序①：宿主半没重启（端点不认、一次都没读成功）——状态条要如实说读不到，不能什么都不显示', async () => {
  const { shown } = wire(async () => { throw new Error('Unknown Pro Tester endpoint: pro-tester/watch'); });
  await flush();
  assert.ok(shown.length > 0, `读不到状态时必须说出来（"宿主半没重启"不能伪装成"一切正常"）；实际注册的段：${JSON.stringify(shown)}`);
});

test('时序②：修到一半宿主半重启——不能继续把旧的「修复中 剩 2/3」挂在状态条上', async () => {
  let mode: 'ok' | 'down' = 'ok';
  const { shown, ticks } = wire(async () => {
    if (mode === 'down') throw new Error('Unknown Pro Tester endpoint: pro-tester/watch');
    return watching;
  });
  await flush();
  assert.equal(shown[0]?.label, '修复中', '第一轮读到修复：段在');

  mode = 'down';
  ticks[0]!();
  await flush();
  const face = `${shown[0]?.label ?? ''} ${shown[0]?.status ?? ''} ${shown[0]?.tone ?? ''}`;
  assert.match(face, /读不到/, `宿主读不到了，状态条必须说出来，不能继续显示旧状态；实际：${JSON.stringify(shown[0])}`);
});

test('兜底芯片同一条口径：读不到时说理由，而不是渲染空串', () => {
  // SSR 不跑 effect，所以这里用组件自带的测试入口把"读失败"那一帧钉住（与 test/fix-watch.test.ts 同一种做法）。
  const html = renderToStaticMarkup(
    createElement(FixWatchItem, { call: async () => null, initial: null, initialBroken: 'Unknown Pro Tester endpoint: pro-tester/watch' } as never),
  );
  assert.match(html, /读不到/, '读失败要说出来（这就是"宿主半没重启"那一帧）');
});
