/**
 * 探针 7（性能方向）基准：watch 轮询的实际代价与形状。
 *
 * 只用 node 自带 mock timers 推进模拟时间，不真等 5 秒。
 */
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

interface Harness {
  calls: number;
  updates: number;
  updatesWithChangedPayload: number;
  registers: number;
  inflight: number;
  maxInflight: number;
}

/** 造一个接线用的假 ctx：effect 同步执行并留下注销函数；没有 inputStatusBar 服务。 */
function fakeCtx() {
  const cleanups: (() => void)[] = [];
  const ctx = {
    effect: (fn: () => unknown) => {
      const off = fn();
      if (typeof off === 'function') cleanups.push(off as () => void);
    },
  };
  return { ctx: ctx as never, cleanups };
}

/** 容器段 API 的替身：记录 update 的调用与"内容是否真的变了"。 */
function fakeContainer(h: Harness) {
  let previous = '';
  return {
    register: () => {
      h.registers += 1;
      return () => undefined;
    },
    update: (_id: string, patch: unknown) => {
      h.updates += 1;
      const now = JSON.stringify(patch);
      if (now !== previous) h.updatesWithChangedPayload += 1;
      previous = now;
      return true;
    },
  };
}

const watching = {
  state: 'watching' as const,
  since: 1,
  nudges: 0,
  pending: 2,
  total: 3,
  items: [{ id: 'f_a', title: 'a' }, { id: 'f_b', title: 'b' }],
};

function newHarness(): Harness {
  return { calls: 0, updates: 0, updatesWithChangedPayload: 0, registers: 0, inflight: 0, maxInflight: 0 };
}

test('基准①：兜底模式下接线层每 5 秒问一次宿主，结果没有任何消费者（paint 早返回）', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const h = newHarness();
  const { ctx, cleanups } = fakeCtx();
  let fallbackRegistered = 0;
  wireWatch({
    ctx,
    call: async () => {
      h.calls += 1;
      const next = { ...watching };
      return next;
    },
    // 兜底芯片（FixWatchItem）在真实入口里就是在这里挂上的；它自己还有一条 5 秒轮询。
    registerFallback: () => {
      fallbackRegistered += 1;
      return () => undefined;
    },
  });
  await new Promise((resolve) => setImmediate(resolve)); // 让首帧那次 sync 的 await 跑完
  mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.reset();
  for (const off of cleanups) off();

  console.log(`[基准①] 60 秒内接线层 call('pro-tester/watch') 次数 = ${h.calls}`);
  console.log(`[基准①] 兜底注册次数 = ${fallbackRegistered}；段注册次数 = ${h.registers}（没有容器，段画不出来）`);
  // 正确行为：没有容器、也没有任何消费者时，不该每 5 秒去问一次宿主（结果被 paint() 丢掉）。
  assert.equal(h.calls, 1, `没有容器时 60 秒内不该反复问宿主；实测 ${h.calls} 次`);
});

test('基准②：容器在时，每 5 秒 update 一次——内容没变也照样 update', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const h = newHarness();
  const { ctx, cleanups } = fakeCtx();
  const container = fakeContainer(h);
  (ctx as { get?: unknown }).get = () => container;
  wireWatch({ ctx, call: async () => ({ ...watching }), registerFallback: () => () => undefined });
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.reset();
  for (const off of cleanups) off();

  console.log(`[基准②] 60 秒内 host 调用 = ${h.calls}，段 update = ${h.updates}，其中内容真的变了 = ${h.updatesWithChangedPayload}`);
  // 正确行为：摘要没变就不该调 update（容器的 update 无条件 emit → 整条状态条重渲染）。
  assert.equal(h.updates, h.updatesWithChangedPayload, `内容没变的 update 有 ${h.updates - h.updatesWithChangedPayload} 次`);
});

test('基准③：宿主变慢时 setInterval 不会等在飞的那次——并发 RPC 越堆越多', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const h = newHarness();
  const { ctx, cleanups } = fakeCtx();
  (ctx as { get?: unknown }).get = () => fakeContainer(h);
  wireWatch({
    ctx,
    // 宿主卡住：这次调用永远不回来（真实对应：宿主半在跑修复、RPC 排队）。
    call: () => {
      h.calls += 1;
      h.inflight += 1;
      h.maxInflight = Math.max(h.maxInflight, h.inflight);
      return new Promise(() => undefined);
    },
    registerFallback: () => () => undefined,
  });
  mock.timers.tick(60_000);
  mock.timers.reset();
  for (const off of cleanups) off();

  console.log(`[基准③] 宿主卡住 60 秒：发出去的 RPC = ${h.calls}，同时在飞的最大值 = ${h.maxInflight}`);
  // 正确行为：上一次还没回来就不该再发（自排程 setTimeout 或 in-flight 判据）。
  assert.equal(h.maxInflight, 1, `同时在飞的 RPC 最多 1 条；实测 ${h.maxInflight} 条`);
});
