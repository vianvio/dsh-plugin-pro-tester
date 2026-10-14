/**
 * 发现 B 的用例：上限与进展判据删掉后，判定不再看任何本地状态 → 清单一条没清也一直推。
 * 断言**正确行为**：跑失败 = 现象被抓住。每次 steer = 一轮模型调用。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';

test('对照方一直不写回时，宿主不该无限地推（50 次「这一轮要结束了」全投出去了）', async () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  const store = { load: async () => run, current: () => run, mutate: async (change: (run: unknown) => unknown) => change(run) };
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;
  let steers = 0;
  const agent = { id: 's', steer: () => void (steers += 1) };
  installFixLoop(ctx, {
    storeFor: () => store as never,
    agents: () => ({ get: () => agent }),
    log: () => undefined,
    logWarn: () => undefined,
    enabled: () => true,
  });

  for (let i = 0; i < 50; i += 1) {
    await handlers.get('agent/turn-stopping')!({ agent, signal: new AbortController().signal });
  }
  assert.ok(steers < 50, `清单一条都没清（全是 open），宿主仍然真的投了 ${steers} 次催办；判据不看 nudges、也不看有没有推进`);
});
