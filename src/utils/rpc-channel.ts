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
 * 所以这里不再把命运交给那一条路径：
 *
 *  1. 在**一个声明了 `connection` + `webServer` 的作用域**里（隔离要求，绕不过去：实测
 *     `ctx.get('webServer')` 在真 DSH 里读到的是 `undefined`）**自己往 `webServer` 上挂前缀路由**，
 *     信任检查直接用 DSH 自己的 `connection.requestRejection`——不另造一套、也不放宽；
 *  2. 自己挂失败才退回 `ctx.connection.rpc.handle()`；
 *  3. 两条都不行、或作用域**迟迟没建立**（服务没到，回调根本不会跑）→ 20 秒看门狗明确报出来，
 *     而不是让日志一片空白。
 *
 * 线上协议与 DSH 的 `rpcFetchHandler` 对齐（照 `dsh-client-connection/lib/index.js` 写）：
 * 请求 `{type:'client-request', rpcId, method, payload}`，响应 `{type:'server-response', rpcId, result}`，
 * `result` 是 `{ok:true,value}` 或 `{ok:false,error:{code,message,details}}`。客户端那一半用的还是
 * `connection.rpc.call(channel, …)`，不需要知道这条路由是谁挂上去的。
 */

/** 与 DSH 的 `DEFAULT_MAX_REQUEST_BODY_BYTES` 同一量级：我们的载荷都很小。 */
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
/**
 * 注册是**可能延后**完成的：`ctx.inject(...)` 的回调在服务到齐之后才跑（真 DSH 上实测就是异步的）。
 * 所以这里不返回"成没成"——那会在延后的情况下**误报失败**（第一版就误报了，还顺带触发一次没必要的
 * 上报）。改用回调：只有到看门狗那一刻还没成功，才叫失败。
 */

interface NodeishRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  on(event: 'data' | 'end' | 'error', listener: (chunk?: unknown) => void): void;
}
interface NodeishResponse { writeHead(status: number, headers?: Record<string, string>): void; end(body?: string): void }
type TrustFence = (request: unknown) => number | undefined;
interface ConnectionLike {
  /** DSH 0.2.x 的信任检查方法；0.3.0 移除，改由 `admit()` 与 `webServer` 路由级鉴权取代。 */
  requestRejection?: TrustFence;
  /** DSH 0.3.0 的统一准入方法：返回 `{ peer }` 或 `{ rejection: 401 | 403 | 503 }`。 */
  admit?: (request: unknown) => { peer?: unknown; rejection?: number } | undefined;
  rpc?: {handle: (channel: string, handler: RpcDispatch) => unknown};
}
interface Scope {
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

export function installRpcChannel(input: {
  ctx: unknown;
  channel: string;
  dispatch: RpcDispatch;
  label: string;
  log: RpcLog;
  scopedToServices: (ctx: unknown, services: readonly string[], run: (scoped: unknown) => void) => void;
  onFailure?: (reason: string) => void;
}): void {
  const {ctx, channel, dispatch, label, log} = input;
  let live = false;
  let via: 'own' | 'connection' | 'none' = 'none';
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const clearWatchdog = (): void => {
    if (!watchdog) return;
    clearTimeout(watchdog);
    watchdog = undefined;
  };
  const registerEffect = (scope: unknown, cleanup: () => void, desc: string): void => {
    const target = typeof (scope as {effect?: unknown})?.effect === 'function'
      ? (scope as {effect: (fn: () => () => void, label?: string) => unknown})
      : (ctx as {effect?: (fn: () => () => void, label?: string) => unknown});
    target.effect?.(() => cleanup, desc);
  };

  /**
   * 先直接读插件自己的 ctx。
   *
   * 为什么不是 `ctx.inject(...)` 的子 context：实测（真 DSH，见 `.local` 里的探针）子 context 上
   * `webServer` 读不到——DSH 的 host-webserver 把服务隔离了，**只有插件顶层 `inject` 声明过的 fiber
   * 才看得见**。DSH 自己的 `dsh-host-frontend-static` 就是这么写的：`inject = ["webServer","connection"]`
   * 然后直接用 `ctx.webServer.registerFallback(...)`。读取本身可能抛（cordis 对未声明的服务抛
   * `cannot get property … without inject`），所以这里逐项 try。
   */
  const direct = ctx as {webServer?: Scope['webServer']; connection?: Scope['connection']};
  const readDirect = <T>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };
  const directScope: Scope = {
    webServer: readDirect(() => direct.webServer),
    connection: readDirect(() => direct.connection),
  };
  const tryConnectionRpc = (scope: Scope, owner: unknown): boolean => {
    const rpc = scope.connection?.rpc;
    if (typeof rpc?.handle !== 'function') return false;
    try {
      const disposeHandle = rpc.handle(channel, dispatch);
      if (typeof disposeHandle === 'function') {
        registerEffect(owner, () => {
          try {
            const pending = (disposeHandle as () => unknown)();
            if (pending && typeof (pending as PromiseLike<unknown>).then === 'function') {
              void Promise.resolve(pending).catch(() => {});
            }
          } catch { /* 卸载清理不向外抛 */ }
        }, `${label}: unregister ${channel} rpc`);
      }
      log.info('rpc', `${channel} 已注册（DSH connection）`);
      live = true; via = 'connection';
      clearWatchdog();
      return true;
    } catch (error) {
      log.warn('rpc', `${channel} 通过 DSH connection 注册失败`, {error: error instanceof Error ? error.message : String(error)});
      return false;
    }
  };
  const tryRegister = (scope: Scope, owner: unknown): boolean => {
    // DSH 0.3.0+ 的 `connection.rpc.handle` 已修复隔离读取并统一走 `auth: 'required'` + `bridge`，优先走官方路径。
    if (isV03Connection(scope.connection) && tryConnectionRpc(scope, owner)) return true;

    // **不要把方法拆出来单独调用**：`register` 内部要读 `this.prefixes`，拆出来 `this` 就丢了
    // （第一版就是这么错的，真 DSH 上回 `Cannot read properties of undefined (reading 'prefixes')`）。
    const webServer = scope.webServer;
    const connection = scope.connection;
    const fence = resolveFence(connection);

    // 自己挂：只借 DSH 的 webServer 与它自己的信任检查。
    if (typeof webServer?.register !== 'function' || !fence) {
      log.warn('rpc', `${channel} 这条 context 上看不到 webServer/信任检查`, {
        webServer: typeof webServer?.register === 'function',
        requestRejection: typeof connection?.requestRejection === 'function',
        admit: typeof connection?.admit === 'function',
      });
      return false;
    }
    try {
      const disposeRoute = webServer.register({kind: 'prefix', path: channel, handler: makeOwnHandler({channel, dispatch, label, fence, log})});
      if (typeof disposeRoute === 'function') {
        registerEffect(owner, () => { (disposeRoute as () => void)(); }, `${label}: unregister ${channel} route`);
      }
      log.info('rpc', `${channel} 已注册（插件自己的路由）`);
      live = true; via = 'own';
      clearWatchdog();
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (/duplicate/i.test(text)) {
        log.error('rpc', `${channel} 路由重复注册（旧实例未卸载，当前实例不可用）`, {detail: text});
        return false;
      }
      log.warn('rpc', `${channel} 自己挂路由失败`, {error: text});
      return false;
    }
  };

  // 1) 插件自己的 ctx（顶层 inject 声明过，DSH 自己的前端插件也是这么读的）。
  if (tryRegister(directScope, ctx)) { return; }

  // 2) 再试声明了服务的子作用域（旧版本 cordis 上它才是可行的那条路）。
  input.scopedToServices(ctx, ['connection', 'webServer'], (scoped) => {
    if (tryRegister(scoped as Scope, scoped)) return;
    // 3) 都挂不上 → 退回 DSH 的规范路径。
    if (!tryConnectionRpc(scoped as Scope, scoped)) {
      log.error('rpc', `${channel} 三种注册方式都失败`, {hint: '客户端会看到 HTTP 405'});
    }
  });
  finish();

  /** 收尾：看门狗（真正的失败判据）；同步已注册成功时不启动，插件卸载时自动清理。 */
  function finish(): void {
    if (live) return;
    /** 看门狗：服务没到时回调根本不会跑，日志里什么都不会出现——那正是最难查的状态。 */
    watchdog = setTimeout(() => {
      watchdog = undefined;
      if (live) return;
      const reason = '注册未完成：connection/webServer 至少缺一个，或几种注册方式都失败（详见 rpc 日志行）';
      log.error('rpc', `${channel} 超时仍未注册成功（客户端会看到 HTTP 405）`, {afterMs: watchdogMs()});
      input.onFailure?.(reason);
    }, watchdogMs());
    (watchdog as unknown as {unref?: () => void}).unref?.();
    registerEffect(ctx, clearWatchdog, `${label}: clear ${channel} watchdog`);
  }
}

/** 我们自己那条路由：协议照 DSH 的 `rpcFetchHandler`，信任检查用它自己的（0.3.0 已由 webServer 鉴权传入 peer 时不再重复拦截）。 */
function makeOwnHandler(input: {channel: string; dispatch: RpcDispatch; label: string; fence: TrustFence; log: RpcLog}) {
  const {channel, dispatch, label, fence, log} = input;
  return async (request: NodeishRequest, response: NodeishResponse, peer?: unknown) => {
    // 与 DSH 一致：只收 POST，其余一律 404（这条路径上没有别的东西）。
    // **每一条静默拒绝都留一行 warn**（真发现）：从前这几处什么都不记，客户端只看到 404/413/400，
    // 而日志里一个字都没有——"面板打不开"这类问题因此完全查不到（宿主半的日志是唯一的现场）。
    if ((request.method ?? 'GET') !== 'POST') {
      log.warn('rpc', `${channel} 收到非 POST 请求（回 404）`, {method: request.method ?? 'GET', url: request.url});
      response.writeHead(404); response.end('not found'); return;
    }
    const rejection = peer === undefined ? fence(request) : undefined;
    if (rejection !== undefined) {
      log.warn('rpc', `${channel} 被信任检查挡下（回 ${rejection}）`, {status: rejection, url: request.url});
      response.writeHead(rejection);
      response.end(rejection === 401 ? 'unauthorized' : rejection === 503 ? 'authentication unavailable' : 'forbidden');
      return;
    }
    const endpoint = new URL(request.url ?? '/', 'http://dsh.internal').pathname.slice(channel.length).replace(/^\//, '');
    const body = await readBody(request);
    if (body === undefined) {
      log.warn('rpc', `${channel} 请求体过大（回 413）`, {url: request.url});
      response.writeHead(413, {connection: 'close'}); response.end(); return;
    }
    let envelope: {type?: unknown; rpcId?: unknown; method?: unknown; payload?: unknown} | undefined;
    try { envelope = JSON.parse(body) as typeof envelope; } catch { envelope = undefined; }
    const rpcId = typeof envelope?.rpcId === 'string' ? envelope.rpcId : 'invalid';
    const reply = (result: unknown) => {
      response.writeHead(200, {'content-type': 'application/json'});
      response.end(JSON.stringify({type: 'server-response', rpcId, result}));
    };
    if (!envelope || envelope.type !== 'client-request' || typeof envelope.method !== 'string') {
      log.warn('rpc', `${channel} 收到的不是 client-request 信封`, {rpcId, type: envelope?.type ?? null, url: request.url});
      reply({ok: false, error: {code: 'gateway/bad-request', message: 'invalid client-request envelope', details: {}}});
      return;
    }
    if (endpoint === '' || envelope.method !== endpoint) {
      log.warn('rpc', `${channel} 端点与方法对不上（客户端拼错了？）`, {rpcId, method: envelope.method, endpoint});
      reply({ok: false, error: {code: 'gateway/bad-request', message: `method ${JSON.stringify(String(envelope.method))} does not match endpoint ${JSON.stringify(endpoint)}`, details: {}}});
      return;
    }
    try {
      reply(await dispatch(envelope.method, envelope.payload));
    } catch (error) {
      reply({ok: false, error: {code: `${label}/error`, message: error instanceof Error ? error.message : String(error), details: {}}});
    }
  };
}

/** 读请求体；超过上限返回 undefined（调用方回 413）。 */
function readBody(request: NodeishRequest): Promise<string | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let received = 0;
    let done = false;
    const finish = (value: string | undefined) => { if (!done) { done = true; resolve(value); } };
    const declared = request.headers['content-length'];
    if (typeof declared === 'string' && Number(declared) > MAX_BODY_BYTES) { finish(undefined); return; }
    request.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      received += buffer.byteLength;
      if (received > MAX_BODY_BYTES) { finish(undefined); return; }
      chunks.push(buffer);
    });
    request.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    request.on('error', () => finish(undefined));
  });
}
