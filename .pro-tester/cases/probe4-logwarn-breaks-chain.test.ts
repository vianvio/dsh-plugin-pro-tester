/** 缺口②：pre-step 的 catch 里自己再调 deps.logWarn（src/pro-tester/host/fix-loop.ts:107），没有二次保护——
 * 日志口一坏，异常逃出 catch，next?.() 走不到，整条 waterfall 被否决（2026-10-14 事故形状）。今天红。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('日志口自己抛错时链也必须走完：next 照调、决策照传', async () => {
  const store = new RunStore(scratchPath(`p4-logwarn-${Math.random().toString(36).slice(2)}.json`));
  store.set({ ...createRun('监督', { paths: ['src'], repo: '/tmp/demo' }), fixLoop: startFixWatch({ at: 1 }) });
  const ctx = new Context();
  ctx.on('agent/pre-step' as never, (async (_p: unknown, next: () => unknown) => (await next()) as never) as never, { prepend: true } as never);
  installFixLoop(ctx as never, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's' }) }),
    log: () => undefined,
    logWarn: () => { throw new Error('日志口坏了'); },
    enabled: () => { throw new Error('开关读爆了'); }, // 监督自己出错（同 fix-loop-waterfall.test.ts 的来源）
  });
  const builtin = { kind: 'enter', messages: [] };
  const out = await (ctx.waterfall as never as (n: string, p: unknown, next: () => unknown) => Promise<unknown>)(
    'agent/pre-step',
    { agent: { id: 's' }, messages: [], signal: new AbortController().signal, step: 1 },
    () => builtin,
  );
  assert.equal(out, builtin, '日志口坏掉不许否决链（否则每个会话每条消息都发不出去）');
});
