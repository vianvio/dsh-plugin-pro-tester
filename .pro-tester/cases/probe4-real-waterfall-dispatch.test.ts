/** 缺口①：waterfall 契约只在手写假 ctx（test/fix-loop-waterfall.test.ts:29）上验过——这里换成真
 * @deepseek-ai/cordis 派发 + 平台形状的 prepend 观察者（dsh-agent/lib/index.js:193：await next() 后读
 * decision.kind）。HEAD 版实现放进这条链会复现 Cannot read properties of undefined (reading 'kind')。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('真实 cordis waterfall：旁路监听不否决链，平台那条 prepend 观察者读得到 decision.kind', async () => {
  const store = new RunStore(scratchPath(`p4-real-${Math.random().toString(36).slice(2)}.json`));
  store.set({ ...createRun('监督', { paths: ['src'], repo: '/tmp/demo' }), fixLoop: startFixWatch({ at: 1 }) });
  const ctx = new Context();
  ctx.on('agent/pre-step' as never, (async (_p: unknown, next: () => unknown) => {
    const decision = (await next()) as { kind?: string }; // 平台的 model-selection 就是这一句
    return decision.kind === 'reject' ? decision : decision;
  }) as never, { prepend: true } as never);
  installFixLoop(ctx as never, { storeFor: () => store, agents: () => ({ get: () => ({ id: 's' }) }), log: () => undefined, logWarn: () => undefined, enabled: () => true });
  const builtin = { kind: 'enter', messages: [{ id: 'm-builtin' }] };
  const out = await (ctx.waterfall as never as (n: string, p: unknown, next: () => unknown) => Promise<unknown>)(
    'agent/pre-step',
    { agent: { id: 's' }, messages: [{ id: 'm-user', role: 'user', source: { kind: 'user' } }], signal: new AbortController().signal, step: 2 },
    () => builtin,
  );
  assert.equal(out, builtin, '决策必须原样传到最外层（链没被否决）');
  assert.equal(store.current()!.fixLoop?.state, 'stopped', '旁路观察照常生效：用户又说话了 → 解除');
});
