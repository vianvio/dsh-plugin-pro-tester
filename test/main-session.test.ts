import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { scratchPath } from './helpers/scratch.js';
import { prepareMainSession } from '../src/pro-tester/host/main-session.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { startRun } from '../src/pro-tester/dispatch/start-run.js';
import { startProbes } from '../src/pro-tester/dispatch/start.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { sessionIdForRun } from '../src/pro-tester/domain/run-session.js';
import { bindPanelSession } from '../src/pro-tester/panel/session-binding.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { fakeParent, fakeSubagents } from './helpers/subagents.js';
import { testWebRecipe } from './helpers/web-recipe.js';

function fixture(blank = true) {
  const session = { id: 'session-owner', header: { cwd: '/repo' } };
  const sent: { content: { text: string }[] }[] = [];
  let resolveSent!: () => void;
  const messageSent = new Promise<void>((resolve) => { resolveSent = resolve; });
  const listeners = new Set<(session: unknown, event: { type: string }) => void>();
  const parent = { ...fakeParent(), session, followup: (message: (typeof sent)[number]) => { sent.push(message); resolveSent(); } };
  const ctx = {
    get: (name: string) => {
      if (name === 'agents') return { get: (id: unknown) => String(id) === session.id ? parent : undefined, roots: () => [parent] };
      if (name === 'sessionProjections') return { stateOf: (target: unknown, key: string) => {
        assert.equal(target, session);
        assert.equal(key, 'sessionListMetadata');
        return { blank };
      } };
      return undefined;
    },
    on: (name: string, listener: (session: unknown, event: { type: string }) => void) => {
      assert.equal(name, 'session/event');
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const run = createRun('诊断仓库', { paths: [], repo: '/repo' });
  run.sessionId = session.id;
  const emit = (source = session) => {
    if (source === session) blank = false;
    for (const listener of listeners) listener(source, { type: 'turn/start' });
  };
  return { ctx: ctx as never, run, parent, sent, listeners, emit, messageSent };
}

test('空白会话先开始真实回合；只接受绑定会话的 turn/start，并清理监听', async () => {
  const f = fixture();
  let ready = false;
  const pending = prepareMainSession(f.ctx, f.run).then(() => { ready = true; });
  const repeated = prepareMainSession(f.ctx, f.run);
  assert.equal(f.sent.length, 1, '重复请求不应把启动消息投两次');
  assert.match(f.sent[0]!.content[0]!.text, new RegExp(f.run.id));
  assert.match(f.sent[0]!.content[0]!.text, /不要重复派发探针/);
  f.emit({ id: 'other-session', header: { cwd: '/other' } });
  await Promise.resolve();
  assert.equal(ready, false, '其它会话开始回合不能解除等待');
  f.emit();
  await Promise.all([pending, repeated]);
  assert.equal(ready, true);
  assert.equal(f.listeners.size, 0);
  await prepareMainSession(f.ctx, f.run);
  assert.equal(f.sent.length, 1, '正式会话不再重复启动');
});

test('没有绑定或绑定目标消失时拒绝，不能投给唯一的其它会话', async () => {
  const f = fixture(false);
  delete f.run.sessionId;
  await assert.rejects(prepareMainSession(f.ctx, f.run), /尚未关联主会话/);
  f.run.sessionId = 'missing-session';
  await assert.rejects(prepareMainSession(f.ctx, f.run), /当前不可用/);
  assert.equal(f.sent.length, 0);
});

test('启动消息失败时不假装成功，监听与等待计时器都释放', async () => {
  const f = fixture();
  f.parent.followup = () => { throw new Error('cannot wake'); };
  await assert.rejects(prepareMainSession(f.ctx, f.run), /cannot wake/);
  assert.equal(f.listeners.size, 0);
});

test('面板开始执行：先固化主会话，再把子代理挂到同一父代理', { timeout: 5000 }, async () => {
  const f = fixture();
  const store = new RunStore(scratchPath('main-session-panel.json'));
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  let calls = 0;
  let resolveStarted!: () => void;
  const childStarted = new Promise<void>((resolve) => { resolveStarted = resolve; });
  const seam = { ...fake.seam, start: async (provider: string, request: Parameters<typeof fake.seam.start>[1]) => {
    calls++;
    resolveStarted();
    assert.equal(request.parent, f.parent);
    return fake.seam.start(provider, request);
  } };
  const pending = handlePanelEndpoint('pro-tester/new', { sessionId: f.parent.session.id, description: '检查主会话关联', strategies: ['logging'] }, {
    storeFor: () => store, subagents: seam, webRecipe: testWebRecipe, log: () => undefined,
    resolveParent: (id) => id === f.parent.session.id ? f.parent : undefined,
    prepareMainSession: async (run) => { assert.equal(run.sessionId, f.parent.session.id); await prepareMainSession(f.ctx, run); },
  });
  await f.messageSent;
  assert.equal(f.sent.length, 1);
  assert.equal(calls, 0, '主会话还没开始真实回合时不能先派子代理');
  f.emit();
  const reply = await pending;
  assert.equal(reply.ok, true, reply.error?.message);
  assert.equal((reply.value as any).run.sessionId, f.parent.session.id);
  assert.equal((reply.value as any).autoDispatch.started, true);
  await childStarted;
  assert.ok(calls > 0);
});

test('主会话 id 落盘与增量重读；明确拒绝改投另一会话或另一个父代理', async () => {
  const path = scratchPath('main-session-persistence.json');
  const store = new RunStore(path);
  const { run } = await startRun({ store }, { cwd: '/repo', sessionId: 'owner', description: '绑定' });
  const reloaded = new RunStore(path);
  await reloaded.load();
  assert.equal(reloaded.current()?.sessionId, 'owner');
  await reloaded.mutate((live) => { live.sessionId = 'journal-owner'; });
  await new RunStore(path).load().then((live) => assert.equal(live?.sessionId, 'journal-owner'));
  assert.equal(sessionIdForRun(run, undefined), 'owner');
  assert.throws(() => sessionIdForRun(run, 'other'), /不能改投/);
  const fake = fakeSubagents(() => ({}));
  const outcome = await startProbes({ store, subagents: fake.seam, parent: { session: { id: 'other' } }, sessionId: 'owner', signal: new AbortController().signal, webRecipe: testWebRecipe }, run, { strategies: ['logging'] });
  assert.match(outcome.unavailable ?? '', /父会话/);
  assert.equal(fake.prompts.length, 0);
});

test('固定会话的 RPC：操作、轮询和不带 id 的详情请求都绑定 owner，缺失 id 不执行请求', async () => {
  const calls: unknown[][] = [];
  const current = { id: 'owner', cwd: '/repo' };
  const bound = bindPanelSession(async (...args) => { calls.push(args); return {}; }, current);
  current.id = 'other';
  current.cwd = '/other';
  for (const endpoint of ['pro-tester/dispatch', 'pro-tester/verify', 'pro-tester/fix', 'pro-tester/state', 'pro-tester/detail'] as const) {
    await bound.call(endpoint, { sessionId: 'other', id: 'finding' });
    assert.deepEqual(calls.at(-1), [endpoint, { sessionId: 'owner', id: 'finding' }]);
  }
  assert.deepEqual(bound.session(), { id: 'owner', cwd: '/repo' });
  const absent = bindPanelSession(async () => { throw new Error('不该调用'); }, {});
  await assert.rejects(absent.call('pro-tester/new'), /尚未关联主会话/);
});

test('DSH 0.4.0：优先用 sessionProjections.getProjections(sessionListMetadata) 判定空白会话，不调用已弃用 stateOf', async () => {
  const session = { id: 'session-040', header: { cwd: '/repo' } };
  const sent: unknown[] = [];
  const listeners = new Set<(source: unknown, event: { type: string }) => void>();
  let blank = true;
  let projectionError: Error | undefined;
  const parent = { ...fakeParent(), session, followup: (msg: unknown) => { sent.push(msg); } };
  const ctx = {
    get: (name: string) => {
      if (name === 'agents') return { get: (id: unknown) => String(id) === session.id ? parent : undefined };
      if (name === 'sessionProjections') {
        return {
          getProjections: (target: unknown, keys: string[]) => {
            assert.equal(target, session);
            assert.deepEqual(keys, ['sessionListMetadata']);
            return projectionError
              ? { values: {}, error: projectionError }
              : { values: { sessionListMetadata: { blank } } };
          },
          stateOf: () => { throw new Error('有 getProjections 时不应调用已弃用的 stateOf'); },
        };
      }
      return undefined;
    },
    on: (_name: string, listener: (source: unknown, event: { type: string }) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const run = createRun('0.4.0 空白会话测试', { paths: [], repo: '/repo' });
  run.sessionId = session.id;
  const pending = prepareMainSession(ctx as never, run);
  assert.equal(sent.length, 1);
  blank = false;
  for (const listener of listeners) listener(session, { type: 'turn/start' });
  await pending;
  await prepareMainSession(ctx as never, run);
  assert.equal(sent.length, 1, '已非空白会话不应重复触发启动回合');
  projectionError = new Error('metadata failed');
  await prepareMainSession(ctx as never, run);
  assert.equal(sent.length, 1, '投影报错时不误判为空白会话');
});
