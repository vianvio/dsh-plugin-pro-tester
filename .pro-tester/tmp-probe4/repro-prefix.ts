/** 用真实 cordis dispatcher 跑**未修版**（HEAD）的 pre-step 监听：看它是不是真的把整条链否决掉。 */
import { Context } from '@deepseek-ai/cordis';
import { installFixLoop } from '/tmp/probe4/fix-loop-prefix.ts';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

const store = new RunStore(scratchPath(`probe4-prefix-${Math.random().toString(36).slice(2)}.json`));
const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
run.fixLoop = startFixWatch({ at: 1 });
store.set(run);

const ctx = new Context();
ctx.on('agent/pre-step' as never, (async (_payload: unknown, next: () => unknown) => {
  const decision = (await next()) as { kind?: string };
  if (decision.kind === 'reject') return decision;
  return decision;
}) as never, { prepend: true } as never);
installFixLoop(ctx as never, {
  storeFor: () => store,
  agents: () => ({ get: () => ({ id: 's' }) }),
  log: () => undefined,
  logWarn: () => undefined,
  enabled: () => true,
});

try {
  const out = await (ctx.waterfall as never as (name: string, payload: unknown, next: () => unknown) => Promise<unknown>)(
    'agent/pre-step',
    { agent: { id: 's' }, messages: [{ id: 'm-user', role: 'user', source: { kind: 'user' } }], signal: new AbortController().signal, step: 2 },
    () => ({ kind: 'enter', messages: [] }),
  );
  console.log('未修版：没抛错，决策 =', JSON.stringify(out));
} catch (error) {
  console.log('未修版：真实 dispatcher 下复现 →', error instanceof Error ? error.message : String(error));
}
