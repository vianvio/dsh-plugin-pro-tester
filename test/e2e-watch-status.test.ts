/**
 * **端到端：客户端 → 面板通道 → 宿主端点**（真产物 + 真路由 + 真 run 文件）。
 *
 * ## 为什么要有这条（用户问出来的问题）
 *
 * "为什么你之前写的测试用例测不出这问题？"——因为两侧的测试各自都对，中间那条**契约**没人守：
 *
 * * 宿主侧的测试用一份**合法**的请求体（`{ sessionId: 's' }`）直接调端点 → 全绿；
 * * 客户端侧只断言"注册了哪些挂载点"（`client-entry.test.ts`）→ 也全绿；
 * * 于是"**每个按会话取数的请求都必须带 sessionId**"这件事，**没有任何测试碰过**。
 *
 * 真 bug（2026-10-16）：状态栏那段调 `pro-tester/watch` **不带 sessionId** → 宿主 `stores.for(undefined)`
 * 落到 `__no-session__` 桶 → 永远回 `null` → 段永远不画。零测试变红。
 *
 * 这条测试把两侧接起来：**真产物 client.js**（不是源码替身）+ 假 ctx 把 RPC 路由到**真的**
 * `handlePanelEndpoint` + 真的 `RunStores` 与 run 文件。于是"客户端实际发了什么、宿主实际回了什么"
 * 都在断言范围内——上面那个 bug 在这里会当场变红（没有段被注册）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { RunStores } from '../src/pro-tester/persistence/stores.js';
import { startFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { createRun, pushEvent } from '../src/pro-tester/persistence/mutations.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { fakeParent } from './helpers/subagents.js';
import { scratchPath } from './helpers/scratch.js';

const BUNDLE = fileURLToPath(new URL('../lib/client.js', import.meta.url));
const require_ = createRequire(import.meta.url);

/** 加载真产物（自注册外壳），拿它的 `apply`。 */
function loadClient(): { apply: (ctx: unknown) => void } | null {
  if (!existsSync(BUNDLE)) return null;
  const scope = globalThis as { window?: unknown };
  let spec: { factory?: (req: (id: string) => unknown) => { apply: (ctx: unknown) => void } } | undefined;
  scope.window = { __ModuleLoader__: { load: (loaded: typeof spec) => { spec = loaded; } } };
  try {
    // **清掉 require 缓存**：产物是自注册外壳，第二次 require 拿的是缓存、`load` 不会再被调用，
    // 于是 spec 是 undefined（真踩过：同一个文件里第二条用例直接红在加载器上）。
    delete require_.cache[BUNDLE];
    require_(BUNDLE);
  } finally {
    delete scope.window;
  }
  assert.ok(spec?.factory, 'lib/client.js 必须是自注册外壳');
  return spec.factory(require_);
}

interface Segment {
  id: string;
  label: string;
  status: string;
  tone: string;
  order: number;
}

/** 假 ctx：把 RPC 路由到**真**端点；`inputStatusBar` 假装是状态条容器。 */
function fakeHost(input: { stores: RunStores; sessionId: string | undefined; container?: boolean }) {
  const rpcCalls: { endpoint: string; payload: Record<string, unknown> }[] = [];
  const segments: Segment[] = [];
  const slots: { name: string; id: string }[] = [];
  const effects: (() => void)[] = [];
  const updates: { id: string; patch: Partial<Segment> }[] = [];

  const deps = {
    storeFor: (sessionId?: string) => input.stores.for(sessionId),
    subagents: undefined,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    log: () => undefined,
    logWarn: () => undefined,
    hostBuild: () => ({ marker: 'test', loadedAt: 1, bundlePath: '/x', loadedMtime: 1, diskMtime: 1, stale: false }),
  } as never;

  const api = {
    register: (item: Segment) => {
      segments.push(item);
      return () => {
        const at = segments.indexOf(item);
        if (at >= 0) segments.splice(at, 1);
      };
    },
    update: (id: string, patch: Partial<Segment>) => {
      updates.push({ id, patch });
      const found = segments.find((segment) => segment.id === id);
      if (found) Object.assign(found, patch);
      return found !== undefined;
    },
  };

  const ctx = {
    slots: {
      inject: (name: string, make: () => { id?: string } | void) => {
        // 回调**可能什么都不返回**（我们的兜底是在里面调 `register` 的），也可能返回注册项。
        const made = make() as { id?: string } | undefined;
        slots.push({ name, id: String(made?.id ?? '') });
      },
      register: (def: { id?: string; name?: string; inject?: () => { call?: unknown } }) => {
        slots.push({ name: def.name ?? 'conversation.input.dock', id: String(def.id ?? '') });
        if (def.name === 'conversation.view') (ctx as { __viewConfig?: unknown }).__viewConfig = def;
        return () => undefined;
      },
    },
    connection: {
      rpc: {
        call: async (_channel: string, endpoint: string, payload: Record<string, unknown>) => {
          rpcCalls.push({ endpoint, payload });
          return handlePanelEndpoint(endpoint, payload, deps);
        },
      },
    },
    sessions: { list: { getSnapshot: () => ({ current: input.sessionId, byId: input.sessionId ? { [input.sessionId]: { cwd: '/tmp/ws' } } : {} }) } },
    get: (name: string) => (input.container && name === 'inputStatusBar' ? api : undefined),
    inject: (_names: string[], callback: (scope: unknown) => void) => {
      if (input.container) callback({ inputStatusBar: api, effect: (fn: () => unknown) => void effects.push(fn as () => void) });
    },
    effect: (fn: () => unknown) => {
      const disposer = fn();
      if (typeof disposer === 'function') effects.push(disposer as () => void);
    },
  };
  /** 收尾：把 effect 的注销函数都调一遍（客户端会起 5 秒轮询；不收的话测试进程不退出）。 */
  const dispose = (): void => {
    for (const off of effects) off();
    effects.length = 0;
  };
  return { ctx, rpcCalls, segments, slots, updates, dispose };
}

/** 从假 ctx 里取出面板视图的 `call`（入口 apply 时把 `{ call, session }` 交给了视图）。 */
function viewCallOf(ctx: unknown): { call: (endpoint: string, payload?: unknown) => Promise<unknown> } | undefined {
  const registered = (ctx as { __viewConfig?: { inject?: () => { call?: unknown } } }).__viewConfig;
  const call = registered?.inject?.().call;
  return typeof call === 'function' ? { call: call as (endpoint: string, payload?: unknown) => Promise<unknown> } : undefined;
}

const depsOf = (stores: RunStores) =>
  ({
    storeFor: (sessionId?: string) => stores.for(sessionId),
    subagents: undefined,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    log: () => undefined,
    logWarn: () => undefined,
  }) as never;

test('端到端：客户端真的向宿主问到了"修复中"，并注册成状态条的一段（带 sessionId）', async (t) => {
  const client = loadClient();
  if (!client) return t.skip('还没跑 npm run build（npm test 会先构建）');

  // 真 run：这个会话里点了「开始修复」（两条没结论、一条已修）。
  const stores = new RunStores({ log: () => undefined });
  const run = createRun('提交记录：3 项', { paths: ['src'], repo: '/tmp/ws' });
  for (const [id, title] of [['f_a', '第一条'], ['f_b', '第二条'], ['f_c', '第三条']] as const) {
    run.findings.push({ id, title, kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  }
  run.checklist = { results: { f_c: { status: 'fixed', at: 1 } } };
  run.fixLoop = startFixWatch({ at: 1 });
  stores.for('session-1').set(run);
  await stores.for('session-1').mutate(() => undefined);

  const host = fakeHost({ stores, sessionId: 'session-1', container: true });
  t.after(() => host.dispose());
  client.apply(host.ctx);
  // 轮询是 5 秒一次，但接线时会先同步读一次：等那一轮微任务跑完。
  await new Promise((resolve) => setTimeout(resolve, 30));

  const watchCall = host.rpcCalls.find((call) => call.endpoint === 'pro-tester/watch');
  assert.ok(watchCall, `客户端必须真的问过 pro-tester/watch（实际问了：${host.rpcCalls.map((c) => c.endpoint).join('、')}）`);
  assert.equal(watchCall.payload.sessionId, 'session-1', '**按会话取数的请求必须带 sessionId**（不带就落进 __no-session__ 桶，什么都读不到）');

  const segment = host.segments.find((item) => item.id === 'pro-tester-fix');
  assert.ok(segment, '修复中就该注册一段（这就是那次真 bug 会当场变红的地方）');
  assert.equal(segment.label, '修复中');
  assert.equal(segment.status, '剩 2/3');
  assert.equal(segment.tone, 'running');
});

test('端到端：没有修复时不注册段；你一发消息（监督关闭）就变成"修复已停"', async (t) => {
  const client = loadClient();
  if (!client) return t.skip('还没跑 npm run build');

  const stores = new RunStores({ log: () => undefined });
  const run = createRun('提交记录：3 项', { paths: ['src'], repo: '/tmp/ws' });
  run.findings.push({ id: 'f_a', title: '第一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  stores.for('session-1').set(run);

  // ① 没点过「开始修复」：不注册任何段（状态条上不该出现东西）。
  const cold = fakeHost({ stores, sessionId: 'session-1', container: true });
  t.after(() => cold.dispose());
  client.apply(cold.ctx);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(cold.segments, [], '没有修复：状态条上什么都不注册');

  // ② 监督已经关闭（你在会话里又发了消息）：那一段要如实说"修复已停"。
  const stopped = createRun('提交记录：3 项', { paths: ['src'], repo: '/tmp/ws' });
  stopped.findings.push({ id: 'f_a', title: '第一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  stopped.fixLoop = { ...startFixWatch({ at: 1 }), state: 'stopped', stopReason: 'user-message', note: '用户又在同一个会话里发了消息：监督关闭（不再拦截）' };
  stores.for('session-1').set(stopped);
  const warm = fakeHost({ stores, sessionId: 'session-1', container: true });
  t.after(() => warm.dispose());
  client.apply(warm.ctx);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const segment = warm.segments.find((item) => item.id === 'pro-tester-fix');
  assert.ok(segment, '停掉之后那一段还在（它要如实说"为什么停"）');
  assert.equal(segment.label, '修复已停');
  assert.equal(segment.status, '会话收到新消息', '文案是用户定的标准，照抄');
});

test('端到端：**每个**按会话取数的客户端请求都带 sessionId（这一条就是那次 bug 的守卫）', async (t) => {
  const client = loadClient();
  if (!client) return t.skip('还没跑 npm run build');

  const stores = new RunStores({ log: () => undefined });
  const run = createRun('范围', { paths: ['src'], repo: '/tmp/ws' });
  stores.for('session-1').set(run);
  const host = fakeHost({ stores, sessionId: 'session-1', container: false });
  t.after(() => host.dispose());
  client.apply(host.ctx);

  // ① 状态栏那条路（容器不在 → 兜底芯片）会请求 watch。
  await new Promise((resolve) => setTimeout(resolve, 30));
  // ② 面板那条路：从注册项里取出 `call`，真的发一次 state（客户端入口交给视图的就是它）。
  const view = viewCallOf(host.ctx);
  assert.ok(view, '面板视图必须拿到 call');
  await view.call('pro-tester/state');

  const sessionScoped = host.rpcCalls.filter((call) => call.endpoint !== 'pro-tester/settings');
  assert.ok(sessionScoped.length > 0, '至少要发出过一个按会话取数的请求');
  for (const call of sessionScoped) {
    assert.equal(call.payload.sessionId, 'session-1', `${call.endpoint} 的请求体里必须有 sessionId`);
  }
});
