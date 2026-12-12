/**
 * 自己那条路由的**静默拒绝都要留痕**：404 / 信任检查 / 413 / 信封不对 / 端点对不上。
 *
 * 真发现：这五处从前什么都不记——客户端只看到 404（或 413、400），而宿主日志里一个字都没有。
 * 面板"打不开/点不动"这类问题因此完全查不到：宿主半的日志就是唯一现场。这条测试把每一处钉成
 * "回错误码 + 一行 warn"（不是 info：拒绝是失败）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { installRpcChannel } from '../src/utils/rpc-channel.js';

type Logged = { level: string; scope: string; message: string; data?: Record<string, unknown> };
type Handler = (request: unknown, response: unknown) => Promise<void>;

/** 挂一条自己路由的假宿主：`webServer.register` 捕获 handler，`requestRejection` 模拟信任检查。 */
function harness(options: { rejection?: number } = {}) {
  const logged: Logged[] = [];
  const responses: { status?: number; body?: string }[] = [];
  let handler: Handler | undefined;
  const log = {
    info: (scope: string, message: string, data?: Record<string, unknown>) => logged.push({ level: 'info', scope, message, ...(data ? { data } : {}) }),
    warn: (scope: string, message: string, data?: Record<string, unknown>) => logged.push({ level: 'warn', scope, message, ...(data ? { data } : {}) }),
    error: (scope: string, message: string, data?: Record<string, unknown>) => logged.push({ level: 'error', scope, message, ...(data ? { data } : {}) }),
  };
  installRpcChannel({
    ctx: {
      webServer: { register: (route: { handler?: Handler }) => { handler = route.handler; return true; } },
      connection: { requestRejection: () => options.rejection },
    },
    channel: '/pro-tester/rpc',
    dispatch: async (method) => ({ ok: true, result: { method } }),
    label: 'pro-tester',
    log,
    scopedToServices: () => {},
  });
  assert.ok(handler, '自己那条路由必须挂上（否则后面测的就不是这条路了）');
  const call = async (request: Record<string, unknown>) => {
    const reply: { status?: number; body?: string } = {};
    responses.push(reply);
    await handler!({ headers: {}, ...request }, {
      writeHead: (status: number) => { reply.status = status; },
      end: (body?: string) => { reply.body = body; },
    });
    return reply;
  };
  const warns = (): string[] => logged.filter((line) => line.level === 'warn').map((line) => line.message);
  return { call, warns, logged };
}

const bodyOf = (value: string) => ({
  method: 'POST' as const,
  url: '/pro-tester/rpc/pro-tester/state',
  on(event: string, listener: (chunk?: unknown) => void) {
    if (event === 'data') listener(Buffer.from(value));
    if (event === 'end') listener();
  },
});

test('非 POST：回 404，并留一行 warn（客户端看到的 404 在日志里必须有对应）', async () => {
  const fake = harness();
  const reply = await fake.call({ method: 'GET', url: '/pro-tester/rpc/x' });
  assert.equal(reply.status, 404);
  assert.equal(fake.warns().length, 1);
  assert.match(fake.warns()[0] ?? '', /非 POST/);
});

test('信任检查挡下：回它给的状态码，并留一行 warn（401/403 不许无声）', async () => {
  const fake = harness({ rejection: 403 });
  const reply = await fake.call(bodyOf(JSON.stringify({ type: 'client-request', rpcId: 'r1', method: 'pro-tester/state' })));
  assert.equal(reply.status, 403);
  assert.match(fake.warns().join('\n'), /信任检查/);
});

test('请求体过大：回 413，并留一行 warn', async () => {
  const fake = harness();
  // 直接把一个超大 body 塞进去：路由自己的上限（readBody）会判 413。
  const reply = await fake.call(bodyOf('x'.repeat(2 * 1024 * 1024)));
  assert.equal(reply.status, 413);
  assert.match(fake.warns().join('\n'), /过大/);
});

test('信封不对 / 端点对不上：都回 bad-request，且各留一行 warn（客户端拼错了要能查）', async () => {
  const fake = harness();
  const badEnvelope = await fake.call(bodyOf('{"hello":"world"}'));
  assert.equal(badEnvelope.status, 200);
  assert.match(String(badEnvelope.body), /bad-request/);
  const mismatch = await fake.call(bodyOf(JSON.stringify({ type: 'client-request', rpcId: 'r2', method: 'pro-tester/state-typo' })));
  assert.match(String(mismatch.body), /bad-request/);
  const warns = fake.warns();
  assert.equal(warns.length, 2, `两处拒绝各要有留痕，实际：${warns.join(' | ')}`);
  assert.match(warns[0] ?? '', /信封/);
  assert.match(warns[1] ?? '', /对不上/);
});

test('正常一轮不许报 warn：别让留痕变成噪音', async () => {
  const fake = harness();
  const reply = await fake.call(bodyOf(JSON.stringify({ type: 'client-request', rpcId: 'r3', method: 'pro-tester/state' })));
  assert.equal(reply.status, 200);
  assert.match(String(reply.body), /"ok":true/);
  assert.deepEqual(fake.warns(), []);
  assert.equal(fake.logged.some((line) => line.level === 'error'), false);
});

test('DSH 0.3.0：仅有 admit + rpc.handle（无 requestRejection）时优先走官方 rpc.handle、零警告且卸载可清理', async () => {
  const logged: Logged[] = [];
  const log = {
    info: (scope: string, message: string, data?: Record<string, unknown>) => logged.push({ level: 'info', scope, message, ...(data ? { data } : {}) }),
    warn: (scope: string, message: string, data?: Record<string, unknown>) => logged.push({ level: 'warn', scope, message, ...(data ? { data } : {}) }),
    error: (scope: string, message: string, data?: Record<string, unknown>) => logged.push({ level: 'error', scope, message, ...(data ? { data } : {}) }),
  };
  let registeredChannel = '';
  let disposed = false;
  const cleanups: (() => void)[] = [];
  installRpcChannel({
    ctx: {
      webServer: { register: () => { throw new Error('0.3.0 有 rpc.handle 时不应再绕道自挂路由'); } },
      connection: {
        admit: () => ({ peer: { id: 'p1' } }),
        rpc: {
          handle: (channel: string) => {
            registeredChannel = channel;
            return async () => { disposed = true; };
          },
        },
      },
      effect: (fn: () => () => void) => { cleanups.push(fn()); },
    },
    channel: '/pro-tester',
    dispatch: async () => ({ ok: true, value: { v: 3 } }),
    label: 'pro-tester',
    log,
    scopedToServices: () => {},
  });
  assert.equal(registeredChannel, '/pro-tester');
  assert.deepEqual(logged.filter((l) => l.level !== 'info'), [], 'DSH 0.3.0 正常注册不得产生 warn/error');
  for (const cleanup of cleanups) cleanup();
  await Promise.resolve();
  assert.equal(disposed, true, '卸载时必须触发 rpc.handle 返回的异步 disposer');
});

test('DSH 0.3.0 兜底：仅有 admit（无 rpc.handle）时照常自挂路由并按 admit 拒/放行', async () => {
  const logged: Logged[] = [];
  let handler: ((req: unknown, res: unknown, peer?: unknown) => Promise<void>) | undefined;
  let admitResult: { peer?: unknown; rejection?: number } = { rejection: 503 };
  installRpcChannel({
    ctx: {
      webServer: { register: (route: { handler?: typeof handler }) => { handler = route.handler; return () => {}; } },
      connection: { admit: () => admitResult },
    },
    channel: '/pro-tester/rpc',
    dispatch: async (method) => ({ ok: true, value: { method } }),
    label: 'pro-tester',
    log: {
      info: (scope, message, data) => logged.push({ level: 'info', scope, message, ...(data ? { data } : {}) }),
      warn: (scope, message, data) => logged.push({ level: 'warn', scope, message, ...(data ? { data } : {}) }),
      error: (scope, message, data) => logged.push({ level: 'error', scope, message, ...(data ? { data } : {}) }),
    },
    scopedToServices: () => {},
  });
  assert.ok(handler);
  const run = async (peer?: unknown) => {
    const reply: { status?: number; body?: string } = {};
    await handler!({ headers: {}, ...bodyOf(JSON.stringify({ type: 'client-request', rpcId: 'r4', method: 'pro-tester/state' })) }, {
      writeHead: (status: number) => { reply.status = status; },
      end: (body?: string) => { reply.body = body; },
    }, peer);
    return reply;
  };
  const denied = await run();
  assert.equal(denied.status, 503);
  assert.equal(denied.body, 'authentication unavailable');
  // webServer 已鉴权并传入 peer 时不再重复拦截
  const preAdmitted = await run({ id: 'peer-from-webserver' });
  assert.equal(preAdmitted.status, 200);
  assert.match(String(preAdmitted.body), /"ok":true/);
  admitResult = { peer: { id: 'p2' } };
  const admitted = await run();
  assert.equal(admitted.status, 200);
  assert.match(String(admitted.body), /"ok":true/);
});
