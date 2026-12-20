// vendored：plugin-shared | 同步锚点与基线校验和见 src/utils/VENDOR.json（改了这里先同步、再更新基线）
/**
 * 把一条浏览器 ↔ 宿主半的 RPC 通道注册牢。
 *
 * 背景（两次真事故）：插件分两半，浏览器那一半要靠一条 HTTP 路由把调用送到宿主半。DSH 提供的是
 * `ctx.connection.rpc.handle(channel, handler)`，而它内部做的是
 * `owner.effect(() => owner.webServer.register(route))`——**`owner` 是读这个服务的那个 context**。
 * 于是"注册不上"有好几种死法，而且大多是静默的：
 *
 *  * cordis 找不到 `webServer` 的路径 → 抛 `cannot get property "webServer" without inject`
 *    （我们踩过两次，第二次是在别人机器上）；
 *  * `connection`/`webServer` 到得比我们晚 → cordis 的 `inject` 是**等待**，等不到就永远不注册；
 *  * `handle()` 的形状在不同版本里不同 → 抛异常；而这类异常如果落在加载阶段的**前面几步之后**，
 *    后面的通道注册根本执行不到（现在每一步都各自 try/catch，见两个宿主半的 apply）；
 *  * 注册成功了但被更早的前缀路由抢先 → POST 落到 SPA 兜底处理器上，回 405。
 *
 * 按连接版本选择顺序。0.3 优先官方 rpc.handle，保留宿主鉴权和 bridge。
 * 旧连接优先注册自有前缀路由，信任判据来自宿主。每个作用域每条路径最多尝试一次。
 * 服务可能延迟就绪，20 秒仍未注册时由看门狗报告。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable } from 'node:stream';
import { redactSecrets } from './diag.js';

/** 面板通道的字节预算。官方 bridge 的共享默认值为 300 MiB。 */
const MAX_BODY_BYTES = 1024 * 1024;
/**
 * 多久还没注册成功就报一声：够慢到不误报，够快到不用等人来问。
 *
 * 每次调用现读环境变量：测试要把这 20 秒压到几毫秒来验"失败会被记下来"，而模块级常量在测试里改不动
 * （导入时就已经求值了）。生产路径上这个变量不存在，就是 20 秒。
 */
const watchdogMs = () => Number(process.env.MESH_RPC_WATCHDOG_MS ?? 20_000);

export interface RpcEnvelope { ok: boolean; value?: unknown; error?: {code: string; message: string; details: Record<string, unknown>} }
export type RpcDispatch = (endpoint: string, payload: unknown) => Promise<RpcEnvelope>;
export interface RpcLog {
  info(scope: string, message: string, data?: Record<string, unknown>): void;
  warn(scope: string, message: string, data?: Record<string, unknown>): void;
  error(scope: string, message: string, data?: Record<string, unknown>): void;
}

interface NodeishRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  aborted?: boolean;
  socket?: { destroyed?: boolean };
  on(event: 'data' | 'end' | 'error' | 'aborted', listener: (chunk?: unknown) => void): void;
}
interface NodeishResponse {
  destroyed?: boolean;
  writableEnded?: boolean;
  writeHead(status: number, headers?: Record<string, string>): void;
  end(body?: string): void;
}
type TrustFence = (request: unknown) => number | undefined;
interface ConnectionLike {
  /** DSH 0.2.x 的信任检查方法；0.3.0 移除，改由 `admit()` 与 `webServer` 路由级鉴权取代。 */
  requestRejection?: TrustFence;
  /** DSH 0.3.0 的统一准入方法：返回 `{ peer }` 或 `{ rejection: 401 | 403 | 503 }`。 */
  admit?: (request: unknown) => { peer?: unknown; rejection?: number } | undefined;
  rpc?: {handle: (channel: string, handler: RpcDispatch) => unknown};
}
interface Scope {
  extend?(meta: object): Scope;
  get?(key: string, ...args: unknown[]): unknown;
  webServer?: {register?: (route: unknown) => unknown};
  connection?: ConnectionLike;
}

/** 归一化两代 DSH 的信任检查：0.2.x 用 `requestRejection`，0.3.0 用 `admit`。 */
function resolveFence(connection: ConnectionLike | undefined): TrustFence | undefined {
  if (typeof connection?.requestRejection === 'function') {
    const fn = connection.requestRejection;
    return (request) => fn.call(connection, request);
  }
  if (typeof connection?.admit === 'function') {
    const fn = connection.admit;
    return (request) => {
      const admission = fn.call(connection, request);
      return typeof admission?.rejection === 'number' ? admission.rejection : undefined;
    };
  }
  return undefined;
}

/** 是否为 DSH 0.3.0+ 的 connection（移除 `requestRejection`，新增 `admit`，`rpc.handle` 内置鉴权与 bridge）。 */
function isV03Connection(connection: ConnectionLike | undefined): boolean {
  return typeof connection?.requestRejection !== 'function' && typeof connection?.admit === 'function';
}

type Cleanup = () => void | Promise<void>;
interface EffectOwner {
  effect?: (body: () => Cleanup, label: string) => unknown;
}

function failure(error: unknown) {
  return {
    name: error instanceof Error ? error.name : 'Error',
    error: redactSecrets(error instanceof Error ? error.message : String(error)),
  };
}

interface NativeRoute {
  path: string;
  auth?: string;
  handler(request: NodeishRequest, response: NodeishResponse, peer?: unknown): Promise<void>;
}

// 标记当前 HTTP 请求是否到达插件，避免正常请求被二次解析，也不在异步上下文中保留正文。
const nativeCall = new AsyncLocalStorage<{dispatched: boolean}>();

/**
 * DSH 0.3 的 rpc.handle 在读取 connection 的上下文取 webServer 并注册带鉴权的路由。
 * 用 Cordis 子上下文只装饰本通道的 register。保留原始路由属性、peer、bridge 和注销句柄，
 * 不修改共享服务，也不触碰 /api 或其他插件。旧宿主没有 extend 时沿用其接口。
 */
function channelConnection(owner: Scope, connection: ConnectionLike, channel: string, log: RpcLog) {
  if (!owner.extend || !owner.get) return connection;
  const local = owner.extend({
    get(key: string, ...args: unknown[]) {
      const value = owner.get!(key, ...args);
      if (key !== 'webServer') return value;
      const server = value as Scope['webServer'];
      if (!server?.register) return value;
      return {register(route: NativeRoute) {
        if (route.path !== channel || route.auth !== 'required') return server.register!(route);
        return server.register!({
          ...route,
          async handler(request: NodeishRequest, response: NodeishResponse, peer?: unknown) {
            if (peer === undefined || response.destroyed || request.method !== 'POST') {
              return route.handler(request, response, peer);
            }
            const started = Date.now();
            const endpoint = endpointOf(request, channel);
            const body = await boundedBody(request, response, channel, endpoint, log);
            if (!body) return;
            // 原始流只读一次。将有界分块交给 bridge，仍由官方 schema 校验、封装响应。
            const input = Object.assign(Readable.from(body.chunks), {
              url: request.url, method: request.method, headers: request.headers, socket: request.socket,
            });
            const call = {dispatched: false};
            await nativeCall.run(call, () => route.handler(input, response, peer));
            if (call.dispatched) return;
            const envelope = parseEnvelope(body.chunks);
            if (envelope?.type !== 'client-request' || typeof envelope.method !== 'string'
                || typeof envelope.rpcId !== 'string' || envelope.method === endpoint) return;
            log.warn('rpc', `${channel} 端点与方法对不上`, {
              channel, stage: 'validate', rpcId: envelope.rpcId, endpoint, method: envelope.method,
              code: 'gateway/bad-request', ms: Date.now() - started,
            });
          },
        });
      }};
    },
  });
  return local.connection ?? connection;
}

export function installRpcChannel(input: {
  ctx: unknown;
  channel: string;
  dispatch: RpcDispatch;
  label: string;
  log: RpcLog;
  scopedToServices: (ctx: unknown, services: readonly string[], run: (scoped: unknown) => void) => void;
  onFailure?: (reason: string) => void;
}): Cleanup {
  const {ctx, channel, dispatch, label, log} = input;
  const direct = ctx as Scope & EffectOwner;
  let live = false;
  let disposed = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let unregister: Cleanup | undefined;
  const clearWatchdog = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = undefined;
  };
  const close = () => {
    disposed = true;
    clearWatchdog();
    return unregister?.();
  };
  const registerEffect = (owner: EffectOwner, cleanup: Cleanup, desc: string) => {
    const target = typeof owner.effect === 'function' ? owner : direct;
    target.effect?.(() => cleanup, desc);
  };

  // 同一回调也可能已被 HTTP bridge 捕获。先封闭该次注册，再等待注销完成。
  function attempt(owner: EffectOwner, method: 'rpc' | 'route', register: (guarded: RpcDispatch) => unknown) {
    let closed = false;
    let pending: Promise<void> | undefined;
    const guarded: RpcDispatch = async (endpoint, payload) => {
      const call = nativeCall.getStore();
      if (call) call.dispatched = true;
      if (closed || disposed) {
        return {ok: false, error: {code: 'gateway/unavailable', message: 'RPC channel closed', details: {}}};
      }
      return dispatch(endpoint, payload);
    };
    try {
      const release = register(guarded);
      const cleanup = () => {
        if (closed) return pending;
        closed = true;
        live = false;
        if (typeof release !== 'function') return;
        const started = Date.now();
        const warn = (error: unknown, mode: string) => log.warn('rpc', `${channel} 注销失败`, {
          channel, stage: 'unregister', method, mode, ms: Date.now() - started, ...failure(error),
        });
        try {
          const result = release();
          if (result && typeof result.then === 'function') {
            pending = Promise.resolve(result).then(() => {}, (error) => warn(error, 'async'));
          }
        } catch (error) { warn(error, 'sync'); }
        return pending;
      };
      try { registerEffect(owner, cleanup, `${label}: unregister ${channel} ${method}`); }
      catch (error) { void cleanup(); throw error; }
      unregister = cleanup;
      live = true;
      clearWatchdog();
      log.info('rpc', method === 'rpc' ? `${channel} 已注册（DSH connection）` : `${channel} 已注册（插件自己的路由）`);
      return true;
    } catch (error) {
      closed = true;
      const data = {channel, stage: 'register', method, ...failure(error)};
      if (method === 'route' && /duplicate/i.test(data.error)) {
        log.error('rpc', `${channel} 路由重复注册（旧实例未卸载，当前实例不可用）`, data);
      } else {
        log.warn('rpc', method === 'rpc' ? `${channel} 通过 DSH connection 注册失败` : `${channel} 自己挂路由失败`, data);
      }
      return false;
    }
  }

  const attempted = new WeakSet<object>();
  function tryRegister(owner: Scope & EffectOwner) {
    if (live || disposed || attempted.has(owner)) return live;
    attempted.add(owner);
    // 未声明注入的属性可能在读取时抛错。不要让某个可选服务的 getter 挡住另一条路。
    const read = <T>(access: () => T): T | undefined => {
      try { return access(); } catch { return undefined; }
    };
    const connection = read(() => owner.connection);
    const modern = isV03Connection(connection);
    const official = () => {
      try {
        const rpc = (modern && connection ? channelConnection(owner, connection, channel, log) : connection)?.rpc;
        const handle = rpc?.handle;
        if (typeof handle !== 'function') return false;
        return attempt(owner, 'rpc', (guarded) => handle.call(rpc, channel, guarded));
      } catch (error) {
        log.warn('rpc', `${channel} 读取 DSH connection RPC 失败`, {channel, stage: 'register', ...failure(error)});
        return false;
      }
    };
    const own = () => {
      const server = read(() => owner.webServer);
      const fence = resolveFence(connection);
      if (!server?.register || !fence) return false;
      return attempt(owner, 'route', (guarded) => server.register!({
        kind: 'prefix', path: channel, ...(modern ? {auth: 'required'} : {}),
        handler: makeOwnHandler({channel, dispatch: guarded, label, fence, log, modern}),
      }));
    };
    return modern ? official() || own() : own() || official();
  }

  if (tryRegister(direct)) return close;
  input.scopedToServices(ctx, ['connection', 'webServer'], (scoped) => {
    if (!disposed && !tryRegister(scoped as Scope & EffectOwner)) {
      log.error('rpc', `${channel} 三种注册方式都失败`, {hint: '客户端会看到 HTTP 405'});
    }
  });
  if (!live) {
    watchdog = setTimeout(() => {
      watchdog = undefined;
      if (live || disposed) return;
      const reason = '注册未完成：connection/webServer 至少缺一个，或几种注册方式都失败（详见 rpc 日志行）';
      log.error('rpc', `${channel} 超时仍未注册成功（客户端会看到 HTTP 405）`, {afterMs: watchdogMs()});
      input.onFailure?.(reason);
    }, watchdogMs());
    watchdog.unref?.();
    registerEffect(direct, close, `${label}: clear ${channel} watchdog`);
  }
  return close;
}

/** 0.3 的 clientRequestSchema 要求 rpcId 与 payload 存在。旧版允许省略 payload。
 * 保持公共模块不依赖特定 DSH 版本，兼容测试以宿主导出的 schema 为对照。
 */
function makeOwnHandler(input: { channel: string; dispatch: RpcDispatch; label: string; fence: TrustFence; log: RpcLog; modern: boolean }) {
  const {channel, dispatch, label, fence, log, modern} = input;
  return async (request: NodeishRequest, response: NodeishResponse, peer?: unknown) => {
    const started = Date.now();
    const endpoint = endpointOf(request, channel);
    if (request.method !== 'POST') {
      log.warn('rpc', `${channel} 收到非 POST 请求（回 404）`, {method: request.method ?? 'GET', endpoint});
      response.writeHead(404); response.end('not found'); return;
    }
    const rejection = peer === undefined ? fence(request) : undefined;
    if (rejection !== undefined) {
      log.warn('rpc', `${channel} 被信任检查挡下（回 ${rejection}）`, {status: rejection, endpoint});
      response.writeHead(rejection);
      response.end(rejection === 401 ? 'unauthorized' : rejection === 503 ? 'authentication unavailable' : 'forbidden');
      return;
    }
    const body = await boundedBody(request, response, channel, endpoint, log);
    if (!body) return;
    const envelope = parseEnvelope(body.chunks);
    const rpcId = typeof envelope?.rpcId === 'string' ? envelope.rpcId : 'invalid';
    const reply = (result: unknown) => {
      if (!canRespond(request, response)) return;
      const text = JSON.stringify({type: 'server-response', rpcId, result});
      response.writeHead(200, {'content-type': 'application/json'});
      response.end(text);
    };
    const badRequest = (reason: string, message: string) => {
      const code = 'gateway/bad-request';
      log.warn('rpc', `${channel} ${reason}`, {
        channel, stage: 'validate', rpcId, endpoint, code, ms: Date.now() - started,
        ...(typeof envelope?.method === 'string' ? {method: envelope.method} : {}),
      });
      reply({ok: false, error: {code, message, details: {}}});
    };
    if (!envelope || envelope.type !== 'client-request' || typeof envelope.method !== 'string'
        || (modern && (typeof envelope.rpcId !== 'string' || !Object.hasOwn(envelope, 'payload')))) {
      badRequest('收到的不是 client-request 信封', 'invalid client-request message');
      return;
    }
    if (!endpoint || envelope.method !== endpoint) {
      badRequest('端点与方法对不上', `method ${JSON.stringify(envelope.method)} does not match endpoint ${JSON.stringify(endpoint)}`);
      return;
    }
    const {method, payload} = envelope;
    let result: RpcEnvelope;
    try {
      result = await dispatch(method, payload);
    } catch (error) {
      const sessionId = (payload as {sessionId?: unknown} | null)?.sessionId;
      const code = `${label}/error`;
      const detail = failure(error);
      log.error('rpc', `${channel} 分发失败`, {
        channel, stage: 'dispatch', rpcId, endpoint, code, ms: Date.now() - started, ...detail,
        ...(typeof sessionId === 'string' ? {sessionId} : {}),
      });
      result = {ok: false, error: {code, message: detail.error, details: {}}};
    }
    reply(result);
  };
}

function endpointOf(request: NodeishRequest, channel: string) {
  return (request.url ?? '/').split(/[?#]/, 1)[0]!.slice(channel.length).replace(/^\//, '');
}

function canRespond(request: NodeishRequest, response: NodeishResponse) {
  return !request.aborted && !request.socket?.destroyed && !response.destroyed && !response.writableEnded;
}

function parseEnvelope(chunks: Buffer[]) {
  try {
    const data = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
    return JSON.parse(data.toString('utf8')) as {type?: unknown; rpcId?: unknown; method?: unknown; payload?: unknown};
  } catch {
    return undefined;
  }
}

async function boundedBody(request: NodeishRequest, response: NodeishResponse, channel: string, endpoint: string, log: RpcLog) {
  const started = Date.now();
  const body = await readBody(request);
  if (body.kind === 'ok') return canRespond(request, response) ? body : undefined;
  const tooLarge = body.kind === 'limit';
  const status = tooLarge ? 413 : 400;
  log.warn('rpc', tooLarge ? `${channel} 请求体过大（回 413）` : `${channel} 请求体读取失败`, {
    channel, endpoint, stage: 'readBody', status, ms: Date.now() - started,
    received: body.received, declared: body.declared, code: body.code,
    ...(body.kind === 'error' ? failure(body.error) : {}),
  });
  if (canRespond(request, response)) {
    response.writeHead(status, {connection: 'close'});
    response.end();
  }
  return undefined;
}

type BodyResult = {kind: 'ok'; chunks: Buffer[]} |
  ({received: number; declared?: number; code: string} & ({kind: 'limit'} | {kind: 'error'; error: unknown}));

/** 声明长度和实际分块分别计量。中断或超限后立即释放缓存，不再拼接、解码。 */
function readBody(request: NodeishRequest): Promise<BodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let received = 0;
    let done = false;
    const raw = request.headers['content-length'];
    const declared = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : undefined;
    const finish = (result: BodyResult) => {
      if (done) return;
      done = true;
      if (result.kind !== 'ok') chunks.length = 0;
      resolve(result);
    };
    const limit = () => finish({kind: 'limit', code: 'PAYLOAD_TOO_LARGE', declared, received});
    const fail = (error: unknown) => {
      const code = (error as {code?: unknown} | null)?.code;
      finish({kind: 'error', error, code: typeof code === 'string' ? code : 'READ_FAILED', declared, received});
    };
    const aborted = () => fail(Object.assign(new Error('request aborted'), {code: 'ECONNABORTED'}));
    if (request.aborted) { aborted(); return; }
    if (declared !== undefined && declared > MAX_BODY_BYTES) { limit(); return; }
    request.on('data', (chunk) => {
      if (done) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      received += buffer.byteLength;
      if (received > MAX_BODY_BYTES) { limit(); return; }
      chunks.push(buffer);
    });
    request.on('end', () => {
      if (!done) finish({kind: 'ok', chunks});
    });
    request.on('error', fail);
    request.on('aborted', aborted);
  });
}
