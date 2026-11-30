// @purpose fix-loop 宿主与域层整合单测：真实 Cordis waterfall 容错、logWarn 异常不断链、批量消息解除监督、连续催办计数与旧 stopReason 读盘规范化（整合原 9 个 fix-loop 碎片）
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/fix-loop.test.ts'
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import '../../../test/helpers/scratch.js';
import { installFixLoop } from '../../../src/pro-tester/host/fix-loop.js';
import { normalizeFixLoop, onTurnStopping, startFixWatch, userSpokeIn } from '../../../src/pro-tester/domain/fix-loop.js';
import { createRun, recordFinding } from '../../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../../test/helpers/scratch.js';

function armedStore(sessionId: string) {
  const store = new RunStore(scratchPath(`unit-fixloop-${sessionId}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`));
  const run = createRun('修复循环', { paths: ['src'] });
  recordFinding(run, { title: '问题 A', kind: 'bug', severity: 'blocker', area: 'a', where: 'a.ts:1', cause: 'a.ts:1', source: 't1', evidence: { command: 'pwd', output: '/tmp' } });
  recordFinding(run, { title: '问题 B', kind: 'risk', severity: 'major', area: 'b', where: 'b.ts:2', cause: 'b.ts:2', source: 't2', evidence: { command: 'pwd', output: '/tmp' } });
  run.fixLoop = startFixWatch({ at: 1 });
  store.set(run);
  return { store, run };
}

describe('fix-loop：Cordis waterfall 容错与事件链完整性', () => {
  test('真实 Cordis waterfall：旁路监听不否决链且 prepend 观察者可读 decision.kind', async () => {
    const ctx = new Context();
    const { store } = armedStore('wf1');
    const agent = { id: 'wf1' };
    let observedKind: unknown;

    ctx.on('agent/pre-step' as never, async (_payload: unknown, next: () => Promise<{ kind: string }>) => {
      const dec = await next();
      observedKind = dec?.kind;
      return dec;
    }, { prepend: true } as never);

    installFixLoop(ctx, {
      storeFor: () => store,
      agents: () => ({ get: (id: string) => (id === 'wf1' ? agent : undefined) }),
      enabled: () => true,
      log: () => undefined,
      logWarn: () => undefined,
    });

    const out = await (ctx as any).waterfall(
      'agent/pre-step',
      { agent, messages: [{ id: 'm-user', role: 'user', source: { kind: 'user' } }] },
      async () => ({ kind: 'enter', messages: [] }),
    );
    assert.equal(out?.kind, 'enter');
    assert.equal(observedKind, 'enter');
    assert.equal(store.current()!.fixLoop?.state, 'stopped');
  });

  test('日志口抛错时不阻断 agent/pre-step 消息投递与 next() 推进', async () => {
    const ctx = new Context();
    const { store } = armedStore('wf-logthrow');
    const agent = { id: 'wf-logthrow' };
    let nextCalls = 0;

    installFixLoop(ctx, {
      storeFor: () => store,
      agents: () => ({ get: () => { throw new Error('agents down'); } }),
      enabled: () => true,
      log: () => { throw new Error('log down'); },
      logWarn: () => { throw new Error('logWarn down'); },
    });

    const dec = await (ctx as any).waterfall(
      'agent/pre-step',
      { agent, messages: [{ id: 'm1', role: 'user', source: { kind: 'user' } }] },
      async () => { nextCalls += 1; return { kind: 'enter', messages: [] }; },
    );
    assert.equal(nextCalls, 1, 'next() 必须恰好被调用一次');
    assert.equal(dec?.kind, 'enter', '即使 logWarn 自己抛错也不得破坏 waterfall 决策');
  });

  test('一步领走多条消息（插件催办在前、用户发言在后）：必须识别用户发言并解除监督', () => {
    const { run } = armedStore('batch-msg');
    const spoke = userSpokeIn(run, [
      { id: 'm-nudge', role: 'user', source: { kind: 'plugin', plugin: 'pro-tester' } },
      { id: 'm-user', role: 'user', source: { kind: 'user' } },
    ]);
    assert.ok(spoke, '批量消息里只要包含真实用户发言就必须解除监督');
    assert.equal(spoke?.messageId, 'm-user');
  });
});

describe('fix-loop：连续催办日志现场与旧版 stopReason 规范化', () => {
  test('连续两轮拦截累加 nudges 且诊断日志记录 sessionId、attempt 与 pending', async () => {
    const ctx = new Context();
    const { store } = armedStore('two-turns');
    const infos: { msg: string; data?: Record<string, unknown> }[] = [];
    const prompts: string[] = [];
    const agent = { id: 'two-turns', steer: (text: string) => { prompts.push(text); } };

    installFixLoop(ctx, {
      storeFor: () => store,
      agents: () => ({ get: () => agent }),
      enabled: () => true,
      log: (msg, data) => infos.push({ msg, data }),
      logWarn: () => undefined,
    });
    await (ctx as any).serial('agent/turn-stopping', { agent, signal: new AbortController().signal });
    await (ctx as any).serial('agent/turn-stopping', { agent, signal: new AbortController().signal });
    assert.equal(store.current()!.fixLoop?.nudges, 2);
    assert.equal(prompts.length, 2);
    assert.ok(infos.some((e) => e.data?.sessionId === 'two-turns' && e.data?.pending === 2 && e.data?.attempt === 2));
  });

  test('无法投递催办（agent 缺 steer/followup/inject）时记录 warn 留痕且不抛错', async () => {
    const ctx = new Context();
    const { store } = armedStore('undeliverable');
    const warns: string[] = [];
    const agent = { id: 'undeliverable' };

    installFixLoop(ctx, {
      storeFor: () => store,
      agents: () => ({ get: () => agent }),
      enabled: () => true,
      log: () => undefined,
      logWarn: (msg) => warns.push(msg),
    });
    await (ctx as any).serial('agent/turn-stopping', { agent, signal: new AbortController().signal });
    assert.ok(warns.length >= 1, '无法催办时必须留 warn');
  });

  test('normalizeFixLoop 过滤未知旧版 stopReason，不泄漏非法枚举到界面', () => {
    const legacy = normalizeFixLoop({ state: 'stopped', watchingSince: 10, nudges: 1, stopReason: 'nudge-limit' });
    assert.ok(legacy);
    assert.equal(legacy!.state, 'stopped');
    assert.equal(legacy!.stopReason, undefined, '非白名单旧 stopReason 必须丢弃');

    const valid = normalizeFixLoop({ state: 'stopped', watchingSince: 10, nudges: 1, stopReason: 'user-message' });
    assert.equal(valid!.stopReason, 'user-message');

    const { run } = armedStore('domain-direct');
    const t1 = onTurnStopping(run, { aborted: false, at: 100 });
    assert.equal(t1.kind, 'steer');
  });
});
