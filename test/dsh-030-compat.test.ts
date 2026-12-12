/**
 * DSH 0.3.0 兼容性守卫：
 * 1. 清单（`engines.dsh` 与 `@deepseek-ai/dsh-*` peerDependencies）必须同时接住 0.1.5-rc.2 / 0.2.x / 0.3.0（含 rc/alpha）并拒绝 0.4.0；
 * 2. 构建产物 `lib/index.js` 必须把 `@deepseek-ai/dsh-atomic-write` 及其 0.3.0 新增的 `@deepseek-ai/dsh-error` 依赖一并内联；
 * 3. 构建产物在真实 DSH 0.3.0 宿主形态下（无 `requestRejection`、无 `agents.roots`、无 `subagents.list`）可干净装配并走通 RPC。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadBuiltHost } from './helpers/built-host.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(`${ROOT}/package.json`, 'utf8')) as {
  version: string;
  engines?: Record<string, string>;
  dsh?: { version?: string };
  peerDependencies?: Record<string, string>;
};

test('package.json：engines.dsh 与 peerDependencies 声明兼容 DSH 0.3.0 且版本号一致', () => {
  assert.equal(pkg.dsh?.version, pkg.version, 'dsh.version 必须与 package.json version 一致');
  assert.equal(pkg.engines?.dsh, '>=0.1.5-rc.2 <0.4.0-0');
  const dshPeers = Object.entries(pkg.peerDependencies ?? {}).filter(([name]) => name.startsWith('@deepseek-ai/dsh-'));
  assert.ok(dshPeers.length >= 6);
  for (const [name, range] of dshPeers) {
    assert.match(range, />=0\.3\.0-0 <0\.4\.0-0/, `${name} 必须声明兼容 0.3.0（含预发布版本）`);
    assert.doesNotMatch(range, /<0\.3\.0-0/, `${name} 不能再把上限卡死在 <0.3.0-0`);
  }
});

test('构建产物 lib/index.js：不把 dsh-atomic-write / dsh-error 留在 external import 里', () => {
  const bundle = readFileSync(`${ROOT}/lib/index.js`, 'utf8');
  const externals = [...new Set([...bundle.matchAll(/from\s+["'](@deepseek-ai\/[^"']+)["']/g)].map((m) => m[1]!))].sort();
  assert.ok(!externals.includes('@deepseek-ai/dsh-atomic-write'), 'dsh-atomic-write 必须打进产物');
  assert.ok(!externals.includes('@deepseek-ai/dsh-error'), 'dsh-error（0.3.0 起由 atomic-write 引入）必须一并打进产物');
  assert.deepEqual(externals, ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-tools']);
});

test('构建产物：在 DSH 0.3.0 宿主形态下无警告装配，经 connection.rpc.handle 走通 state RPC 并干净卸载', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build');
  type RpcHandler = (endpoint: string, payload: unknown) => Promise<{ ok: boolean; value?: any; error?: { message: string } }>;
  let rpcChannel = '';
  let rpcHandler: RpcHandler | undefined;
  let rpcDisposed = false;
  const tools: string[] = [];
  const disposers: (() => void)[] = [];
  const rootAgent = {
    id: 'session-030',
    session: { id: 'session-030', header: { cwd: '/tmp/ws-030' } },
    followup: () => undefined,
  };
  const ctx = {
    tools: { register: (tool: { name: string }) => { tools.push(tool.name); } },
    webServer: { register: () => { throw new Error('0.3.0 应走 connection.rpc.handle'); } },
    connection: {
      admit: () => ({ peer: { id: 'peer-030' } }),
      rpc: {
        handle: (channel: string, handler: RpcHandler) => {
          rpcChannel = channel;
          rpcHandler = handler;
          return async () => { rpcDisposed = true; };
        },
      },
    },
    on: () => () => undefined,
    get: (name: string) => {
      if (name === 'subagents') {
        return {
          getProvider: (p: string) => (p === 'spawn' ? { name: p } : undefined),
          drainDescendants: async () => undefined,
          startActivation: async () => ({ childId: 'c-030', name: 'agent-1', result: Promise.resolve({}), dispose: async () => undefined }),
        };
      }
      if (name === 'agents') return { get: (id: unknown) => (String(id) === 'session-030' ? rootAgent : undefined), list: () => [rootAgent] };
      if (name === 'workingDirectory') return { get: () => '/tmp/ws-030-wt' };
      return undefined;
    },
    effect: (fn: () => unknown) => {
      const cleanup = fn();
      const off = () => { if (typeof cleanup === 'function') cleanup(); };
      disposers.push(off);
      return off;
    },
    logger: { error: () => undefined, warn: () => undefined },
  };
  host.apply(ctx as never);
  assert.equal(tools.length, 9);
  assert.equal(rpcChannel, '/pro-tester');
  assert.ok(rpcHandler);

  const reply = await rpcHandler!('pro-tester/state', { sessionId: 'session-030' });
  assert.equal(reply.ok, true, reply.error?.message ?? '');
  assert.equal(reply.value.parallelism.available, true);
  assert.deepEqual(reply.value.parallelism.providers, ['spawn']);

  for (const off of disposers.splice(0).reverse()) off();
  await Promise.resolve();
  assert.equal(rpcDisposed, true);
});

test('构建产物：接入真实 Cordis 4.2 + 真实 DSH 0.3.0 HostConnectionService / SkillRegistry / AgentRegistry 走通完整 RPC 与卸载', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build');
  const { Readable } = await import('node:stream');
  const { Context, Service } = await import('@deepseek-ai/cordis');
  const connectionPlugin = await import('@deepseek-ai/dsh-client-connection');
  const { SkillRegistry } = await import('@deepseek-ai/dsh-skill');
  const { AgentRegistry } = await import('@deepseek-ai/dsh-agent');

  const ctx = new Context();
  const routes: { path: string; kind: string; auth?: string; handler: (req: unknown, res: unknown, peer?: unknown) => Promise<void> }[] = [];
  class FakeWebServer extends Service {
    host = '127.0.0.1';
    protocol = 'http:';
    constructor(c: InstanceType<typeof Context>) { super(c, 'webServer'); }
    register(route: (typeof routes)[number]) {
      routes.push(route);
      return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1); };
    }
  }
  const tools: string[] = [];
  class FakeTools extends Service {
    constructor(c: InstanceType<typeof Context>) { super(c, 'tools'); }
    register(tool: { name: string }) { tools.push(tool.name); return () => undefined; }
  }
  ctx.plugin(FakeWebServer);
  ctx.plugin(FakeTools);
  ctx.plugin(SkillRegistry);
  ctx.plugin(AgentRegistry);
  ctx.plugin(connectionPlugin as never, undefined as never);
  host.diag.clear();
  const fork = ctx.plugin(host as never, undefined as never);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(tools.length, 9);
  const proRoute = routes.find((route) => route.path === '/pro-tester');
  assert.ok(proRoute, '真实 HostConnectionService 0.3.0 必须注册 /pro-tester 路由');
  assert.equal(proRoute.kind, 'prefix');
  assert.equal(proRoute.auth, 'required');
  const skill = await (ctx as unknown as { skills: { get(name: string, opts: object): Promise<{ content?: string } | undefined> } }).skills.get('pro-tester', {});
  assert.match(skill?.content ?? '', /没有跑过的/);

  const reqBody = JSON.stringify({ type: 'client-request', rpcId: 'rpc-030-live', method: 'pro-tester/settings', payload: {} });
  const req = Object.assign(Readable.from([Buffer.from(reqBody)]), {
    method: 'POST',
    url: '/pro-tester/pro-tester/settings',
    headers: { 'content-type': 'application/json', host: '127.0.0.1:51884' },
    socket: { destroyed: false },
  });
  let statusCode = 0;
  const chunks: Buffer[] = [];
  const res = {
    destroyed: false,
    writableEnded: false,
    setHeader() {},
    writeHead(code: number) { statusCode = code; },
    write(chunk: Buffer | string) { chunks.push(Buffer.from(chunk)); return true; },
    end(chunk?: Buffer | string) { if (chunk) chunks.push(Buffer.from(chunk)); this.writableEnded = true; },
    on() {}, once() {}, off() {}, removeListener() {},
  };
  const peer = (ctx as unknown as { connection: { browserPeer: unknown } }).connection.browserPeer;
  await proRoute.handler(req, res, peer);
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { type: string; rpcId: string; result: { ok: boolean; value?: { flags?: unknown[]; panelHint?: { hostBuild?: { marker?: string } } } } };
  assert.equal(statusCode, 200);
  assert.equal(parsed.type, 'server-response');
  assert.equal(parsed.rpcId, 'rpc-030-live');
  assert.equal(parsed.result.ok, true);
  assert.ok(Array.isArray(parsed.result.value?.flags));
  assert.match(parsed.result.value?.panelHint?.hostBuild?.marker ?? '', /^pro-tester-host /);

  const badLogs = host.diag.list().filter((entry: { level: string }) => entry.level === 'warn' || entry.level === 'error');
  assert.deepEqual(badLogs, [], `真实 DSH 0.3.0 装配与 RPC 不得产生 warn/error：${JSON.stringify(badLogs)}`);

  await fork.dispose();
  assert.equal(routes.some((route) => route.path === '/pro-tester'), false, '卸载必须移除 /pro-tester 路由');
  assert.equal(await (ctx as unknown as { skills: { get(name: string, opts: object): Promise<unknown> } }).skills.get('pro-tester', {}), undefined, '卸载必须注销 skill');
});
