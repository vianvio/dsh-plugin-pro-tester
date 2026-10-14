/**
 * 发现 A 的用例：旁路观察挂在 waterfall 决策缝上，观察者的日志口一抛，pre-step 就不调 next 了。
 * 断言**正确行为**：跑失败 = 现象被抓住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';

test('观察者自己的日志口抛错时，pre-step 也必须调 next 并回传决策', async () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  const store = { load: async () => run, current: () => run, mutate: async (change: (run: unknown) => unknown) => change(run) };
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;
  installFixLoop(ctx, {
    storeFor: () => store as never,
    agents: () => ({ get: () => ({ id: 's' }) }),
    log: () => undefined,
    logWarn: () => {
      throw new Error('日志口坏了（磁盘满 / 订阅者抛）');
    },
    enabled: () => {
      throw new Error('开关读爆了');
    },
  });

  let calls = 0;
  const decision = { kind: 'enter', messages: [] };
  let thrown: unknown;
  try {
    await handlers.get('agent/pre-step')!({ agent: { id: 's' }, messages: [] }, () => {
      calls += 1;
      return decision;
    });
  } catch (error) {
    thrown = error;
  }
  assert.equal(calls, 1, `next 必须被调（实际 ${calls} 次）：不调 = 否决整条链，含平台内置的 {kind:'enter'}（抛出的是 ${thrown instanceof Error ? thrown.message : String(thrown)}）`);
});
