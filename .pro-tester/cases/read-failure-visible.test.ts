/** 读失败必须在状态条上看得见：没见过修复时（宿主半没重启）要说；见过之后也不能继续显示旧状态。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] as { id: string; title: string }[] };

function wire(call: () => Promise<unknown>) {
  const shown: { label: string; status: string; tone: string }[] = [];
  const bar = {
    register: (item: { label: string; status: string; tone: string }) => { shown.push({ ...item }); return () => { shown.splice(0, shown.length); }; },
    update: (_id: string, patch: { label?: string; status?: string; tone?: string }) => { if (shown[0]) Object.assign(shown[0], patch); return true; },
  };
  const ticks: (() => void)[] = [];
  const effects: (() => unknown)[] = [];
  const real = globalThis.setInterval;
  (globalThis as { setInterval: unknown }).setInterval = (fn: () => void) => { ticks.push(fn); return 1 as never; };
  try {
    wireWatch({ ctx: { get: () => bar, effect: (fn: () => unknown) => { effects.push(fn); } } as never, call: call as never, registerFallback: () => () => undefined });
    effects.forEach((fn) => fn());
  } finally {
    (globalThis as { setInterval: unknown }).setInterval = real;
  }
  return { shown, ticks };
}

test('宿主半没重启（一次都没读成功，正是那句红字要覆盖的场景）也要说出来', async () => {
  const { shown } = wire(async () => { throw new Error('Unknown Pro Tester endpoint: pro-tester/watch'); });
  await flush();
  assert.ok(shown.length > 0, `读不到必须说出来；实际注册的段：${JSON.stringify(shown)}`);
});

test('读到过修复之后再读不到：不能继续挂着旧的「修复中」', async () => {
  let down = false;
  const { shown, ticks } = wire(async () => {
    if (down) throw new Error('Unknown Pro Tester endpoint: pro-tester/watch');
    return watching;
  });
  await flush();
  assert.equal(shown[0]?.label, '修复中', '第一轮读到修复');
  down = true;
  ticks[0]!();
  await flush();
  assert.match(`${shown[0]?.label ?? ''} ${shown[0]?.status ?? ''} ${shown[0]?.tone ?? ''}`, /读不到/, `不能继续显示旧状态；实际：${JSON.stringify(shown[0])}`);
});
