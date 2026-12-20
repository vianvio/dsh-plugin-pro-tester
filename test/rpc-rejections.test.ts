/**
 * 自己那条路由的**静默拒绝都要留痕**：404 / 信任检查 / 413 / 信封不对 / 端点对不上。
 *
 * 真发现：这五处从前什么都不记——客户端只看到 404（或 413、400），而宿主日志里一个字都没有。
 * 面板"打不开/点不动"这类问题因此完全查不到：宿主半的日志就是唯一现场。这条测试把每一处钉成
 * "回错误码 + 一行 warn"（不是 info：拒绝是失败）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PassThrough, Readable } from 'node:stream';
import * as connectionPlugin from '@deepseek-ai/dsh-client-connection';
import { clientRequestSchema } from '@deepseek-ai/dsh-client-connection';
import { Context } from '@deepseek-ai/cordis';
import { installRpcChannel, type RpcDispatch, type RpcLog } from '../src/utils/rpc-channel.js';

type Logged = { level: string; scope: string; message: string; data?: Record<string, unknown> };
type Handler = (request: unknown, response: unknown) => Promise<void>;

function capture(logged: Logged[]): RpcLog {
  const entry = (level: string) => (scope: string, message: string, data?: Record<string, unknown>) => {
    logged.push({ level, scope, message, data });
  };
  return { info: entry('info'), warn: entry('warn'), error: entry('error') };
}

/** 挂一条自己路由的假宿主：`webServer.register` 捕获 handler，`requestRejection` 模拟信任检查。 */
function harness(options: { rejection?: number; dispatch?: RpcDispatch } = {}) {
  const logged: Logged[] = [];
  const responses: { status?: number; body?: string }[] = [];
  let handler: Handler | undefined;
  const log = capture(logged);
  installRpcChannel({
    ctx: {
      webServer: { register: (route: { handler?: Handler }) => { handler = route.handler; return true; } },
      connection: { requestRejection: () => options.rejection },
    },
    channel: '/pro-tester/rpc',
    dispatch: options.dispatch ?? (async (method) => ({ ok: true, value: { method } })),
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
  const log = capture(logged);
  let registeredChannel = '';
  const active = new Set<string>();
  const cleanups: (() => unknown)[] = [];
  installRpcChannel({
    ctx: {
      webServer: { register: () => { throw new Error('0.3.0 有 rpc.handle 时不应再绕道自挂路由'); } },
      connection: {
        admit: () => ({ peer: { id: 'p1' } }),
        rpc: {
          handle: (channel: string) => {
            registeredChannel = channel;
            active.add(channel);
            return async () => {
              await new Promise((resolve) => setImmediate(resolve));
              active.delete(channel);
            };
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
  for (const cleanup of cleanups) await cleanup();
  assert.equal(active.size, 0, '卸载返回前必须已释放路由');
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
    log: capture(logged),
    scopedToServices: () => {},
  });
  assert.ok(handler);
  const run = async (peer?: unknown, includePayload = true) => {
    const reply: { status?: number; body?: string } = {};
    await handler!({ headers: {}, ...bodyOf(JSON.stringify({ type: 'client-request', rpcId: 'r4', method: 'pro-tester/state', ...(includePayload ? { payload: {} } : {}) })) }, {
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
  const invalid = { type: 'client-request', rpcId: 'r4', method: 'pro-tester/state' };
  assert.equal(clientRequestSchema.safeParse(invalid).success, false);
  const response = await run(undefined, false);
  assert.equal(JSON.parse(response.body!).result.error.code, 'gateway/bad-request');
});

test('每个作用域按版本选择注册顺序，读取 rpc 或 handle 失败仍能回退', () => {
  for (const mode of ['legacy', 'modern', 'rpc-getter', 'handle-getter']) {
    const calls: string[] = [];
    const logs: Logged[] = [];
    const rpc = {
      get handle() {
        if (mode === 'handle-getter') throw new Error('handle not ready');
        return function (this: unknown) {
          assert.equal(this, rpc);
          calls.push('rpc');
          throw new Error('rpc not ready');
        };
      },
    };
    const connection = {
      get rpc() {
        if (mode === 'rpc-getter') throw new Error('rpc not ready');
        return rpc;
      },
      ...(mode === 'legacy' ? {requestRejection: () => undefined} : {admit: () => ({peer: {}})}),
    };
    const owner = { connection, webServer: { register() {
      calls.push('route');
      if (!mode.endsWith('getter')) throw new Error('route not ready');
      return () => { calls.push('unregister'); };
    } } };
    const close = installRpcChannel({
      ctx: {}, channel: '/test', label: 'test', log: capture(logs), dispatch: async () => ({ok: true}),
      scopedToServices: (_, __, mount) => mount(owner),
    });
    close();
    if (mode.endsWith('getter')) {
      assert.deepEqual(calls, ['route', 'unregister']);
      assert.equal(logs.filter(l => l.level === 'warn').length, 1);
      assert.match(String(logs[0]?.data?.error), /not ready/);
    } else {
      assert.deepEqual(calls, mode === 'legacy' ? ['route', 'rpc'] : ['rpc', 'route']);
      assert.equal(logs.filter(l => l.data?.method === 'rpc').length, 1);
      assert.equal(logs.filter(l => l.level === 'error').length, 1);
    }
  }
});

test('真实 Cordis 卸载等待独立异步注销，重挂后旧回调不能分发', async (t) => {
  const root = new Context();
  t.after(() => root.fiber.dispose());
  const routes = new Map<string, RpcDispatch>();
  const calls: string[] = [];
  const channel = '/test';
  const connection = {admit() {}, rpc: {handle(key: string, handler: RpcDispatch) {
    assert.equal(routes.has(key), false);
    routes.set(key, handler);
    return async () => {
      await new Promise(resolve => setImmediate(resolve));
      routes.delete(key);
    };
  }}};
  const mount = (label: string) => root.plugin({apply(ctx: Context) {
    installRpcChannel({
      ctx: {effect: ctx.effect.bind(ctx), connection}, channel, label, log: capture([]),
      scopedToServices() {}, dispatch: async () => { calls.push(label); return {ok: true}; },
    });
  }});
  const first = mount('old');
  await first.await();
  const old = routes.get(channel)!;
  await first.dispose();
  assert.equal(routes.size, 0);
  const second = mount('new');
  await second.await();
  assert.equal((await old('read', {})).ok, false);
  assert.equal((await routes.get(channel)!('read', {})).ok, true);
  assert.deepEqual(calls, ['new']);
  await second.dispose();
  assert.equal(routes.size, 0);
});

test('自挂路由跨卸载才读完正文时，旧请求不能启动业务', async () => {
  let handler: Handler | undefined;
  let calls = 0;
  const close = installRpcChannel({
    ctx: { webServer: {register: (route: {handler: Handler}) => { handler = route.handler; }}, connection: {requestRejection() {}} },
    channel: '/test', label: 'test', log: capture([]), scopedToServices() {},
    dispatch: async () => { calls++; return {ok: true}; },
  });
  let finish!: () => void;
  let response = '';
  const pending = handler!({
    method: 'POST', url: '/test/read', headers: {},
    on(event: string, fn: (chunk?: unknown) => void) {
      if (event === 'data') fn(Buffer.from('{"type":"client-request","method":"read","payload":{}}'));
      if (event === 'end') finish = fn;
    },
  }, {writeHead() {}, end(body: string) { response = body; }});
  await close();
  finish();
  await pending;
  assert.equal(calls, 0);
  assert.equal(JSON.parse(response).result.error.code, 'gateway/unavailable');
});

test('读取中断和超限分别记录原因，丢弃的分块不再解码，断开后不回写', async (t) => {
  const fake = harness();
  const bad = { method: 'POST', url: '/pro-tester/rpc/read?key=private', headers: {'content-length': '24'},
    on(event: string, fn: (arg?: unknown) => void) {
      if (event === 'data') fn(Buffer.from('abc'));
      if (event === 'error') fn(Object.assign(new Error('token=private-value'), {code: 'ECONNRESET'}));
    } };
  assert.equal((await fake.call(bad)).status, 400);
  const error = fake.logged.at(-1)!.data!;
  assert.equal(error.stage, 'readBody');
  assert.equal(error.code, 'ECONNRESET');
  assert.equal(error.declared, 24);
  assert.equal(error.received, 3);
  assert.doesNotMatch(JSON.stringify(error), /private/);
  assert.deepEqual(await fake.call({...bad, socket: {destroyed: true}}), {});
  const concat = t.mock.method(Buffer, 'concat');
  const oversized = await fake.call({ ...bad, headers: {}, on(event: string, fn: (chunk?: unknown) => void) {
    if (event === 'data') { fn(Buffer.alloc(1024 * 1024)); fn(Buffer.from('x')); fn(Buffer.from('more')); }
    if (event === 'end') fn();
  } });
  assert.equal(oversized.status, 413);
  assert.equal(concat.mock.callCount(), 0);
  assert.equal(fake.logged.at(-1)?.data?.received, 1024 * 1024 + 1);
});

test('兜底分发异常只记一次脱敏日志，保留请求与会话标识', async () => {
  const fake = harness({ dispatch: async () => { throw new TypeError('token=private-value'); } });
  const reply = await fake.call(bodyOf(JSON.stringify({
    type: 'client-request', rpcId: 'r5', method: 'pro-tester/state', payload: {sessionId: 's5'},
  })));
  assert.equal(JSON.parse(reply.body!).result.ok, false);
  const errors = fake.logged.filter(l => l.level === 'error');
  assert.equal(errors.length, 1);
  const info = errors[0]!.data!;
  assert.deepEqual([info.stage, info.rpcId, info.sessionId, info.name], ['dispatch', 'r5', 's5', 'TypeError']);
  assert.doesNotMatch(JSON.stringify(errors), /private-value/);
});

test('真实 0.3 原生路由保留鉴权，分发前拒绝可追溯，正文上限仅作用于当前通道', async (t) => {
  const root = new Context();
  t.after(() => root.fiber.dispose());
  type Route = {path: string; auth: string; handler(req: unknown, res: unknown, peer?: unknown): Promise<void>};
  const routes = new Map<string, Route>();
  root.provide('webServer' as never, {
    host: '127.0.0.1', protocol: 'http:',
    register(route: Route) { routes.set(route.path, route); return () => { routes.delete(route.path); }; },
  } as never);
  await root.plugin(connectionPlugin as never, undefined as never).await();
  const logs: Logged[] = [];
  const calls: string[] = [];
  const plugin = root.plugin({inject: ['connection', 'webServer'], apply(ctx: Context) {
    installRpcChannel({
      ctx, channel: '/test', label: 'test', log: capture(logs), scopedToServices() {},
      dispatch: async (endpoint) => { calls.push(endpoint); return {ok: true}; },
    });
    ctx.connection.rpc.handle('/other', async () => ({ok: true, value: 'unrelated'}));
  }} as never, undefined as never);
  await plugin.await();
  const route = routes.get('/test')!;
  assert.equal(route.auth, 'required');
  const request = (chunks: Buffer[], length?: number, path = '/test/read') => {
    let bytes = 0;
    const body = Readable.from((function* () { for (const buf of chunks) { bytes += buf.length; yield buf; } })());
    return {
      req: Object.assign(body, {method: 'POST', url: path, headers: {
        'content-type': 'application/json', ...(length === undefined ? {} : {'content-length': String(length)}),
      }}),
      bytes: () => bytes,
    };
  };
  const call = async (input: ReturnType<typeof request>, target = route, authenticated = true) => {
    let status = 0;
    const res = Object.assign(new PassThrough(), { writeHead(n: number) { status = n; } });
    let text = '';
    res.on('data', (buf) => { text += buf; });
    await target.handler(input.req, res, authenticated ? root.connection.browserPeer : undefined);
    return {status, result: text ? JSON.parse(text).result : undefined, bytes: input.bytes()};
  };
  const msg = (method: string, data = '') => Buffer.from(JSON.stringify({type: 'client-request', rpcId: 'id-6', method, payload: {data}}));
  const small = msg('read');
  assert.equal((await call(request([small]), route, false)).bytes, 0);
  assert.equal((await call(request([small]))).result.ok, true);
  const typo = msg('wrong', 'never-log-this');
  assert.equal((await call(request([typo.subarray(0, 7), typo.subarray(7)]))).result.error.code, 'gateway/bad-request');
  const warnings = logs.filter(l => l.level === 'warn');
  assert.equal(warnings.length, 1);
  const data = warnings[0]!.data!;
  assert.deepEqual([data.rpcId, data.channel, data.method, data.endpoint, data.code], ['id-6', '/test', 'wrong', 'read', 'gateway/bad-request']);
  assert.doesNotMatch(JSON.stringify(warnings), /never-log-this/);
  const big = msg('read', 'x'.repeat(1024 * 1024));
  const declared = await call(request([big], big.length));
  assert.deepEqual([declared.status, declared.bytes], [413, 0]);
  assert.equal((await call(request([big.subarray(0, 10), big.subarray(10)]))).status, 413);
  assert.deepEqual(calls, ['read']);
  const control = await call(request([big], big.length, '/other/read'), routes.get('/other'));
  assert.equal(control.result.value, 'unrelated');
  await plugin.dispose();
  assert.equal(routes.has('/test'), false);
});
