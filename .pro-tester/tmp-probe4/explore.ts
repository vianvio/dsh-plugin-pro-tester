/** 探针 4（测试缺口）的探索脚本：把「真实 dispatcher / 日志口抛错 / 旧 stopReason / 多消息批次 / nudges 累加」各跑一遍。 */
import { Context } from '@deepseek-ai/cordis';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { startFixWatch, fixLoopLabel } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';
import type { Run } from '../../src/pro-tester/domain/types.js';

function armedRun(): Run {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  return run;
}

// ── ① 真实 cordis dispatcher：平台那条 prepend 观察者读 decision.kind ──────────────
{
  const store = new RunStore(scratchPath(`explore-real-${Math.random().toString(36).slice(2)}.json`));
  store.set(armedRun());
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
  const builtin = { kind: 'enter', messages: [{ id: 'm-builtin' }] };
  try {
    const out = await (ctx.waterfall as never as (name: string, payload: unknown, next: () => unknown) => Promise<unknown>)(
      'agent/pre-step',
      { agent: { id: 's' }, messages: [{ id: 'm-user', role: 'user', source: { kind: 'user' } }], signal: new AbortController().signal, step: 2 },
      () => builtin,
    );
    console.log('① 真实 dispatcher：OK，决策原样 =', String(out === builtin), '，监督状态 =', store.current()?.fixLoop?.state);
  } catch (error) {
    console.log('① 真实 dispatcher：抛错 =', error instanceof Error ? error.message : String(error));
  }
}

// ── ② 日志口自己抛错（catch 里再调 logWarn）────────────────────────────────────
{
  const store = new RunStore(scratchPath(`explore-logwarn-${Math.random().toString(36).slice(2)}.json`));
  store.set(armedRun());
  const ctx = new Context();
  ctx.on('agent/pre-step' as never, (async (_payload: unknown, next: () => unknown) => (await next()) as never) as never, { prepend: true } as never);
  installFixLoop(ctx as never, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's' }) }),
    log: () => undefined,
    logWarn: () => {
      throw new Error('日志口坏了');
    },
    enabled: () => {
      throw new Error('开关读爆了');
    },
  });
  const builtin = { kind: 'enter', messages: [] };
  try {
    const out = await (ctx.waterfall as never as (name: string, payload: unknown, next: () => unknown) => Promise<unknown>)(
      'agent/pre-step',
      { agent: { id: 's' }, messages: [], signal: new AbortController().signal, step: 1 },
      () => builtin,
    );
    console.log('② 日志口抛错：链没断，决策 =', String(out === builtin));
  } catch (error) {
    console.log('② 日志口抛错：链断了 →', error instanceof Error ? error.message : String(error));
  }
}

// ── ③ 旧版本写进盘里的 stopReason（44df82f7 写 no-progress；更早写 nudge-limit / manual）──
{
  const path = scratchPath(`explore-legacy-${Math.random().toString(36).slice(2)}.json`);
  const first = new RunStore(path);
  const run = armedRun();
  run.fixLoop = {
    state: 'stopped',
    watchingSince: 1,
    nudges: 4,
    stopReason: 'no-progress' as never,
    note: '连着 3 次催完清单一条都没减少（还剩 2 条）：不再催了',
  };
  first.set(run);
  await first.persist();
  const reread = new RunStore(path);
  await reread.load();
  const label = fixLoopLabel(reread.current()!);
  console.log('③ 读回旧 stopReason =', JSON.stringify(reread.current()?.fixLoop?.stopReason), '，面板那一行 =', JSON.stringify(label));
}

// ── ④ 一步里领走多条消息：前面是自己投的「开始修复」，后面才是用户的话 ──────────────
{
  const store = new RunStore(scratchPath(`explore-batch-${Math.random().toString(36).slice(2)}.json`));
  const run = armedRun();
  run.fixLoop = startFixWatch({ at: 1, ignoreMessageId: 'm-fix' });
  store.set(run);
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's' }) }),
    log: () => undefined,
    logWarn: () => undefined,
    enabled: () => true,
  });
  await handlers.get('agent/pre-step')!({
    agent: { id: 's' },
    messages: [
      { id: 'm-fix', role: 'user', source: { kind: 'user' } },
      { id: 'm-user', role: 'user', source: { kind: 'user' } },
    ],
  });
  console.log('④ 一批两消息（自己那条 + 用户的话）：状态 =', store.current()?.fixLoop?.state, '，原因 =', store.current()?.fixLoop?.stopReason);
}

// ── ⑤ 连着两轮：nudges 是否累加、第二次推的还是下一条 ────────────────────────────
{
  const store = new RunStore(scratchPath(`explore-nudges-${Math.random().toString(36).slice(2)}.json`));
  store.set(armedRun());
  const steered: string[] = [];
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's', steer: (message: { content: { text: string }[] }) => void steered.push(message.content[0]!.text) }) }),
    log: () => undefined,
    logWarn: () => undefined,
    enabled: () => true,
  });
  const agent = { id: 's' };
  await handlers.get('agent/turn-stopping')!({ agent, signal: new AbortController().signal });
  await handlers.get('agent/turn-stopping')!({ agent, signal: new AbortController().signal });
  console.log('⑤ 两轮之后 nudges =', store.current()?.fixLoop?.nudges, '，steer 次数 =', steered.length);
}
