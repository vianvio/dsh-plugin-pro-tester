/**
 * 探针 4（测试缺口）：直接驱动 `watch-wire.tsx`。
 *
 * 5f250429 的 bug（`segmentOf(...) ?? BROKEN_SEGMENT` 无条件注册 + 注册后再也不撤下）就住在这个文件里，
 * 而 `test/` 下没有任何一条测试 import 它——那条回归测试只打了纯映射 `segmentOf`。
 *
 * 用 `node:test` 的 mock timers（Node 24 的推荐做法）驱动 5 秒轮询，不真等。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [{ id: 'f_a', title: '第一条' }] };
const flush = () => new Promise((resolve) => setImmediate(resolve));

type Item = { id: string; label: string; status: string; tone: string };

/** 假 ctx + 假容器：容器那一侧按 `dsh-plugin-status-bar` v0.2.0 的真实语义实现（register 返回注销函数、update 命中返回 true）。 */
function harness(opts: { containerNow: boolean; replies: (() => unknown)[] }) {
  const registered: Item[] = [];
  const disposed: string[] = [];
  const updates: string[] = [];
  const container = {
    register: (item: Item) => {
      registered.push(item);
      return () => { disposed.push(item.id); const at = registered.indexOf(item); if (at >= 0) registered.splice(at, 1); };
    },
    update: (id: string, patch: Partial<Item>) => {
      updates.push(id);
      const hit = registered.find((entry) => entry.id === id);
      if (hit) Object.assign(hit, patch);
      return hit !== undefined;
    },
  };
  const effectFns: (() => unknown)[] = [];
  const injectFns: ((scope: { inputStatusBar: typeof container; effect: (fn: () => unknown) => void }) => void)[] = [];
  const slotFns: (() => unknown)[] = [];
  let chip = 0;
  let replyIndex = 0;
  const calls: string[] = [];
  const ctx = {
    get: (name: string) => (opts.containerNow && name === 'inputStatusBar' ? container : undefined),
    inject: (_names: string[], cb: never) => { injectFns.push(cb); },
    effect: (fn: () => unknown) => { effectFns.push(fn); },
  };
  const wire = wireWatch({
    ctx: ctx as never,
    call: async (endpoint: string) => {
      calls.push(endpoint);
      const reply = opts.replies[Math.min(replyIndex, opts.replies.length - 1)]!;
      replyIndex += 1;
      return reply();
    },
    // 与 src/client.tsx 里的 registerFallback 同形：槽位就绪的回调可能**晚于**容器出现
    registerFallback: () => {
      let dispose: (() => void) | undefined;
      const slots = {
        inject: (_name: string, cb: () => unknown) => { slotFns.push(cb); },
        register: () => { chip += 1; return () => { chip -= 1; }; },
      };
      slots.inject('conversation.input.dock', () => { dispose = slots.register() as () => void; });
      return () => dispose?.();
    },
  });
  return { wire, container, registered, disposed, updates, effectFns, injectFns, slotFns, calls, chip: () => chip };
}

const boom = () => { throw new Error('宿主半没有上线（Unknown endpoint）'); };

test('1) 容器已在 + 还没见过修复 + 读失败 → 不注册段（不挂红字）', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ containerNow: true, replies: [boom] });
  h.effectFns.forEach((fn) => fn());
  await flush();
  assert.deepEqual(h.registered, [], '没见过修复时读不到不是故障');
  assert.deepEqual(h.calls, ['pro-tester/watch'], '第一次读确实跑了');
});

test('2) 容器已在 + 第一轮读失败，第二/三轮读到 watching → 注册段并按摘要刷新', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ containerNow: true, replies: [boom, () => watching, () => ({ ...watching, pending: 1 })] });
  h.effectFns.forEach((fn) => fn());
  await flush();
  assert.deepEqual(h.registered, [], '第一轮：还没修复，不显示');
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(h.registered.map((entry) => [entry.label, entry.status]), [['修复中', '剩 2/3']], '第二轮：注册「修复中」');
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(h.updates, ['pro-tester-fix'], '第三轮：走 update，不再重复注册');
  assert.equal(h.registered[0]!.status, '剩 1/3');
});

test('3) 修复完成（摘要变 null）→ 段被撤下，容器里不留东西', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ containerNow: true, replies: [() => watching, () => null] });
  h.effectFns.forEach((fn) => fn());
  await flush();
  assert.deepEqual(h.registered.map((entry) => entry.label), ['修复中']);
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(h.registered, [], '清单空了，段要跟着消失');
  assert.deepEqual(h.disposed, ['pro-tester-fix'], '撤下走的是 register 返回的注销函数');
});

test('4) 容器**已在**时插件卸载（唯一的生命周期钩子 = 轮询 effect 回收）→ 段必须撤下', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ containerNow: true, replies: [() => watching] });
  const cleanups = h.effectFns.map((fn) => fn() as () => void);
  await flush();
  assert.deepEqual(h.registered.map((entry) => entry.label), ['修复中'], '注册了段');
  cleanups.forEach((fn) => fn());
  assert.deepEqual(h.disposed, ['pro-tester-fix'], '卸载之后容器里不该还留着我们的段');
  assert.deepEqual(h.registered, [], '否则状态条上冻结着一段「修复中」，而计时器已经没了');
});

test('5) 修复完成之后读失败 → 不该再挂那段红字（seenFix 为真之后再也不复位）', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ containerNow: true, replies: [() => watching, () => null, boom] });
  h.effectFns.forEach((fn) => fn());
  await flush();
  t.mock.timers.tick(5000);      // 第二轮：读回 null（修复完成）
  await flush();
  t.mock.timers.tick(5000);      // 第三轮：读失败
  await flush();
  assert.deepEqual(h.registered, [], '修复已经结束（上一轮读到 null），读不到不是"有修复在进行"');
});

test('6) 容器**晚于**槽位就绪：容器出现时撤掉兜底芯片，只注册段', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ containerNow: false, replies: [() => watching] });
  h.effectFns.forEach((fn) => fn());
  await flush();
  h.slotFns.forEach((fn) => fn());         // 槽位就绪 → 兜底芯片挂上
  assert.equal(h.chip(), 1, '容器还没来：先用自己的芯片');
  h.injectFns.forEach((fn) => fn({ inputStatusBar: h.container, effect: () => undefined }));
  assert.equal(h.chip(), 0, '容器来了：兜底撤掉');
  assert.deepEqual(h.registered.map((entry) => entry.label), ['修复中'], '段注册上去');
});

test('7) 槽位**晚于**容器就绪：容器已接上，兜底芯片不该再挂出来（两份东西并排）', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ containerNow: false, replies: [() => watching] });
  h.effectFns.forEach((fn) => fn());
  await flush();
  h.injectFns.forEach((fn) => fn({ inputStatusBar: h.container, effect: () => undefined }));
  assert.deepEqual(h.registered.map((entry) => entry.label), ['修复中'], '段已经在容器里了');
  h.slotFns.forEach((fn) => fn());         // 槽位这才就绪（conversation.input.dock 由对话 UI 提供，与容器服务两条时间线）
  assert.equal(h.chip(), 0, '容器已经接管，兜底芯片不该再出现');
});

test('8) 卸载之后不再轮询（计时器跟着生命周期走）', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = harness({ containerNow: true, replies: [() => watching] });
  const cleanups = h.effectFns.map((fn) => fn() as () => void);
  await flush();
  const before = h.calls.length;
  cleanups.forEach((fn) => fn());
  t.mock.timers.tick(15000);
  await flush();
  assert.equal(h.calls.length, before, '卸载之后不该再有 RPC');
});
