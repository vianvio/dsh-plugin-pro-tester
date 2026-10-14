/**
 * **waterfall 契约**：`agent/pre-step` 是 cordis 的 waterfall 事件，监听器必须调 `next()` 并把决策传回。
 *
 * 事故回放（2026-10-14）：修复监督的 pre-step 监听器只旁路观察、从不调 `next`，返回 undefined——
 * 平台内置的 `{kind:'enter', messages}` 被整条链否决，外层监听（model-selection、dsh-tool-skill）
 * 拿到 undefined 去读 `decision.kind`，直接抛 "Cannot read properties of undefined (reading 'kind')"。
 * 结果：**每个会话、每条消息**发出去就崩，DSH 普通聊天全瘫——不是只有点过「开始修复」的会话。
 *
 * 这里把契约钉死：next 必须被调（恰好一次）、决策必须原样传回、监督自己出错只许留痕不许弄坏链。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';
import type { Run } from '../src/pro-tester/domain/types.js';

/** 造一份武装过的 run（有一条待办）。 */
function armedRun(): Run {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  return run;
}

/** 与 `fix-loop.test.ts` 同一个够真的宿主 ctx：`on` 只是把处理器存下来，测试自己触发。 */
function fakeCtx() {
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  return {
    handlers,
    ctx: { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never,
  };
}

test('pre-step 必须调一次 next 并把决策原样传回；旁路观察照常生效', async () => {
  const store = new RunStore(scratchPath(`fix-loop-waterfall-${Math.random().toString(36).slice(2)}.json`));
  store.set(armedRun());
  const warnings: string[] = [];
  const { ctx, handlers } = fakeCtx();
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's' }) }),
    log: () => undefined,
    logWarn: (message) => void warnings.push(message),
    enabled: () => true,
  });

  // **顺序**也要钉住：`next()` 必须在旁路观察（`agentRunOf` → `store.load()`）**之前**调。
  // 反过来的话，观察里的读盘会挡在每条消息前面；而且被拒的消息（kind:'reject'）会被当成
  // "用户又说话了"去误解除监督。平台自己的 pre-step 监听器也是先 `await next()`。
  let nextCalled = false;
  let loadRanAfterNext: boolean | null = null;
  const realLoad = store.load.bind(store);
  store.load = async (reload?: boolean) => {
    loadRanAfterNext = nextCalled;
    return realLoad(reload);
  };

  // next 被调恰好一次，决策原样传回（监督只看消息，不碰决策本体）
  let calls = 0;
  const decision = { kind: 'enter', messages: [{ id: 'm-user', role: 'user', source: { kind: 'user' } }] };
  const passed = await handlers.get('agent/pre-step')!({ agent: { id: 's' }, messages: [{ id: 'm-user', role: 'user', source: { kind: 'user' } }] }, () => {
    calls += 1;
    nextCalled = true;
    return decision;
  });
  assert.equal(calls, 1, 'next 必须被调（不调 = 否决整条链，含平台内置的 enter 决策）');
  assert.equal(loadRanAfterNext, true, 'next() 要先于旁路观察（观察里的读盘不许挡在消息前面）');
  assert.equal(passed, decision, '决策必须原样传回，监督不能改写也不能吞掉');
  assert.equal(store.current()!.fixLoop?.state, 'stopped', '旁路观察照常生效：用户又说话了 → 解除');
});

test('这一步被拒（kind:reject）= 消息没送达：不算"用户又说话了"，不许解除监督', async () => {
  const store = new RunStore(scratchPath(`fix-loop-waterfall-reject-${Math.random().toString(36).slice(2)}.json`));
  store.set(armedRun());
  const { ctx, handlers } = fakeCtx();
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's' }) }),
    log: () => undefined,
    logWarn: () => undefined,
    enabled: () => true,
  });

  const rejected = { kind: 'reject' };
  const passed = await handlers.get('agent/pre-step')!(
    { agent: { id: 's' }, messages: [{ id: 'm-user', role: 'user', source: { kind: 'user' } }] },
    () => rejected,
  );
  assert.equal(passed, rejected, '被拒的决策照原样传回');
  assert.equal(store.current()!.fixLoop?.state, 'watching', '消息根本没送达 → 监督继续盯着，不许解除');
});

test('监督自己出错（enabled 抛）只留痕：next 照调、决策照传，不许把用户的消息弄发不出去', async () => {
  const store = new RunStore(scratchPath(`fix-loop-waterfall-throw-${Math.random().toString(36).slice(2)}.json`));
  store.set(armedRun());
  const warnings: string[] = [];
  const { ctx, handlers } = fakeCtx();
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's' }) }),
    log: () => undefined,
    logWarn: (message) => void warnings.push(message),
    enabled: () => {
      throw new Error('开关读爆了');
    },
  });

  let calls = 0;
  const decision = { kind: 'enter', messages: [] };
  const survived = await handlers.get('agent/pre-step')!({ agent: { id: 's' }, messages: [] }, () => {
    calls += 1;
    return decision;
  });
  assert.equal(calls, 1, '监督自己出错也不许否决链');
  assert.equal(survived, decision, '决策照传');
  assert.ok(warnings.some((message) => message.includes('pre-step 里出错了')), '出错要留痕，不是吞掉');
});

test('宿主契约变了、没给 next：**也绝不返回 undefined**，退化成放行并大声留痕', async () => {
  const store = new RunStore(scratchPath(`fix-loop-waterfall-legacy-${Math.random().toString(36).slice(2)}.json`));
  store.set(armedRun());
  const warnings: string[] = [];
  const { ctx, handlers } = fakeCtx();
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's' }) }),
    log: () => undefined,
    logWarn: (message) => void warnings.push(message),
    enabled: () => true,
  });

  const messages = [{ id: 'm-user', role: 'user', source: { kind: 'user' } }];
  const legacy = await handlers.get('agent/pre-step')!({ agent: { id: 's' }, messages });

  // 为什么这条这么严：返回 undefined 正是 2026-10-14 全瘫的形态——外层监听拿它读
  // `decision.kind`，每个会话每条消息必崩。契约真变了也只能退化成"放行这一步"，
  // 绝不能把消息链弄断，而且必须留痕（否则没人知道契约变了）。
  assert.notEqual(legacy, undefined, '绝不能返回 undefined：那是整条消息链崩掉的形态');
  assert.deepEqual(legacy, { kind: 'enter', messages }, '退化成平台内置的默认决策：放行这一步的消息');
  assert.ok(warnings.some((message) => message.includes('没给 next')), '契约变了要大声留痕，不许静默放行');
  assert.equal(store.current()!.fixLoop?.state, 'watching', '没有 next 就没有可靠决策，不旁路观察');
});
