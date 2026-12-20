/**
 * 客户端半入口的装配测试：加载**真产物** `lib/client.js`（不是源码替身），用假 `window` 与假 ctx
 * 调一次 `apply()`。
 *
 * 为什么必须测产物：入口 `src/client.tsx` 只被 `build.mjs` 当 entryPoint，任何测试都没引用过它——
 * 挂载点名写错一个字母、少注册一个挂载点、`inject()` 少给一个服务，176 条测试全绿，只有用户那边
 * 的头部按钮/右侧面板整个不出现（真发现 f_f12b5f4b）。所以这里从产物这一层把装配钉死：
 *
 * * 两个挂载点逐字断言（名字错了就红）；
 * * 注册的组件 id 逐字断言（少注册一个也红）；
 * * `inject()` 给出去的 `call` / `session` 真跑一遍（错误翻译与当前会话读取都覆盖到）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PANEL_ENDPOINTS } from '../src/pro-tester/domain/panel-endpoints.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const BUNDLE = fileURLToPath(new URL('../lib/client.js', import.meta.url));
const require_ = createRequire(import.meta.url);

type Config = { name: string; id: string; inject?: (sessionId?: string) => Record<string, unknown> };
type Register = (def: Config) => unknown;

interface ClientModule {
  apply: (ctx: unknown) => void;
}

/** 加载构建产物：它必须是自注册外壳（`window.__ModuleLoader__.load`），我们接住 factory 自己调。 */
function loadClient(): ClientModule | null {
  if (!existsSync(BUNDLE)) return null;
  const scope = globalThis as { window?: unknown };
  let spec: { id?: string; factory?: (req: (id: string) => unknown) => ClientModule } | undefined;
  let loadCalls = 0;
  scope.window = { __ModuleLoader__: { load: (loaded: typeof spec) => { loadCalls += 1; spec = loaded; } } };
  try {
    delete require_.cache[BUNDLE];
    require_(BUNDLE);
  } finally {
    delete scope.window;
  }
  assert.equal(loadCalls, 1, 'lib/client.js 必须通过 window.__ModuleLoader__.load 注册 1 次');
  assert.ok(spec?.factory, 'lib/client.js 必须是自注册外壳（window.__ModuleLoader__.load）');
  assert.equal(spec.id, 'dsh-plugin-pro-tester', '产物 id 必须与包名逐字相同（DSH 按它认插件）');
  const loaded = spec.factory(require_);
  assert.equal(typeof loaded?.apply, 'function', '客户端模块工厂必须导出可调用的 apply');
  return loaded;
}

/** 假 ctx：接住 inject/register，并记录每一次 RPC。 */
/**
 * 假 ctx：接住 inject/register，并记录每一次 RPC。
 *
 * `snapshot` 可以换：**两代 DSH 的会话列表形状都要能读**（见下面那条回归）。
 */
function fakeCtx(snapshot: unknown = { current: 'session-1', byId: { 'session-1': { cwd: '/work/ws' } } }) {
  const injects: { name: string; make: () => Config }[] = [];
  const registered: Config[] = [];
  const components: { def: Config; component?: (props: Record<string, unknown>) => unknown }[] = [];
  const rpcCalls: unknown[][] = [];
  let reply: unknown = { ok: true, value: { hello: 1 } };
  let thrown: Error | null = null;
  const ctx = {
    slots: {
      inject: (name: string, make: () => Config) => { injects.push({ name, make }); },
      register: (def: Config, component?: (props: Record<string, unknown>) => unknown) => {
        registered.push(def);
        components.push({ def, component });
        return def;
      },
    },
    connection: { rpc: { call: async (...args: unknown[]) => { rpcCalls.push(args); if (thrown) throw thrown; return reply; } } },
    sessions: { list: { getSnapshot: () => snapshot } },
    get: () => undefined,
  };
  return { ctx, injects, registered, components, rpcCalls, select: (value: unknown) => { snapshot = value; }, reply: (value: unknown) => { reply = value; }, fail: (error: Error) => { thrown = error; } };
}

/**
 * 挂载点清单（input.dock 的两个注册项各有职责）：
 *
 * * `conversation.view` —— 对话区「对话 / 轨迹」那一行多出来的「测试专家」tab，注册进去的组件就是视图本体（干活的界面）；
 * * `settings.section` —— 设置页里的**插件设置表单**（开关 + 只读信息；不是面板本体）；
 * * `conversation.input.dock` —— 输入框那条状态栏上的**修复监督芯片**（结构化状态 + 展开细节 + 手动停止）。
 *   另一个 `pro-tester-new` 注册项只在空白新会话显示，排到输入框下方，打开测试表单。
 *
 * 右侧那根共享栏（`shell.overlay`）与头部右上角那颗开关，都已经删掉：面板不再住在窄栏里
 * （见 `src/client.tsx` 的文件头）。
 */
const MOUNTS = ['conversation.view', 'conversation.input.dock', 'conversation.input.dock', 'settings.section'];
const IDS = ['pro-tester', 'pro-tester-new', 'pro-tester-watch', 'pro-tester'];

test('客户端半入口：挂载点与组件 id 一个不许少（加载真产物 lib/client.js）', async (t) => {
  const client = loadClient();
  if (!client) return t.skip('还没跑 npm run build（npm test 会先构建）');
  const fake = fakeCtx();
  client.apply(fake.ctx);

  assert.deepEqual(fake.injects.map((entry) => entry.name), MOUNTS, '挂载点名逐字钉住：写错一个字母，tab 与设置页就不出现');
  for (const entry of fake.injects) entry.make();
  assert.deepEqual(fake.registered.map((entry) => `${entry.name}#${entry.id}`), MOUNTS.map((name, index) => `${name}#${IDS[index]}`));

  // 视图那个注册项就是面板本体：inject() 给出的 call / session 都要真的能用（不再有 closeDetails——
  // 面板不在右侧栏了，"关掉右栏详情"这件事随之消失）。
  const payload = fake.registered[0]!.inject!();
  assert.equal(typeof payload.call, 'function');
  assert.equal(payload.closeDetails, undefined);
  const viewEntry = fake.components.find((entry) => entry.def.name === 'conversation.view' && entry.def.id === 'pro-tester');
  assert.ok(viewEntry?.component, 'conversation.view 必须注册视图组件');
  assert.equal(typeof viewEntry.component, 'function', 'conversation.view 注册项必须是函数组件');
  const viewComponent = viewEntry.component;
  const viewEl = viewComponent({ ...payload, sessionId: 'session-1' }) as {
    props: { 'data-pro-tester-view'?: string; style?: Record<string, unknown>; children?: { key?: string | null } };
  };
  assert.equal(viewEl.props['data-pro-tester-view'], '', '视图根元素必须带 data-pro-tester-view 标记');
  assert.equal(viewEl.props.style?.isolation, 'isolate', '视图根元素必须建立独立层叠上下文（isolation: isolate）');
  assert.equal(viewEl.props.style?.overflow, 'hidden', '视图根元素必须约束滚动容器溢出');
  assert.equal(viewEl.props.style?.minHeight, 0, '视图根元素必须允许在 flex 容器内收缩');
  const viewFromSession = viewComponent(payload) as { props: { children?: { key?: string | null } } };
  assert.equal(viewFromSession.props.children?.key, 'session-1', '省略 sessionId 时应从 session().id 读取面板 key');
  const session = (payload.session as () => unknown)();
  assert.deepEqual(session, { id: 'session-1', cwd: '/work/ws' }, '面板固定自己的主会话');
  const value = await (payload.call as (endpoint: string, body?: unknown) => Promise<unknown>)('pro-tester/state', { sessionId: 'session-1' });
  assert.deepEqual(value, { hello: 1 });
  assert.deepEqual(fake.rpcCalls.at(-1), ['/pro-tester', 'pro-tester/state', { sessionId: 'session-1' }]);
  const launch = fake.registered.find((entry) => entry.id === 'pro-tester-new')!.inject!();
  assert.deepEqual((launch.panelSession as () => unknown)(), session, '新会话入口与对话视图使用同一个当前会话');
  fake.select({ current: 'session-2', byId: { 'session-1': { cwd: '/work/ws' }, 'session-2': { cwd: '/work/other' } } });
  await (launch.call as (endpoint: string, body?: unknown) => Promise<unknown>)('pro-tester/fix', { sessionId: 'session-2' });
  assert.deepEqual(fake.rpcCalls.at(-1), ['/pro-tester', 'pro-tester/fix', { sessionId: 'session-1' }], '切换界面后动作仍属于原诊断，payload 也不能改投主会话');
  assert.deepEqual((launch.panelSession as () => unknown)(), { id: 'session-1', cwd: '/work/ws' });
  const fixedSlot = fake.registered[0]!.inject!('session-1');
  await (fixedSlot.call as (endpoint: string) => Promise<unknown>)('pro-tester/state');
  assert.deepEqual(fake.rpcCalls.at(-1), ['/pro-tester', 'pro-tester/state', { sessionId: 'session-1' }], 'slot 明确传入的会话优先于当前屏幕的会话');
  await (launch.call as (endpoint: string) => Promise<unknown>)('pro-tester/state');
  assert.deepEqual(fake.rpcCalls.at(-1), ['/pro-tester', 'pro-tester/state', { sessionId: 'session-1' }]);

  // **0.2.0 的形状**（真事故）：快照上没有 `current`，屏幕上的会话由 `retainedBy.mainView > 0` 表示。
  // 只认 `current` 的实现会在这里给出 `{}` —— 面板随后拿不到工作区，"读不到 git"与"按描述的路径不对"
  // 都是从这一句开始的（判据在 `panel/current-session.ts`）。
  const modern = fakeCtx({
    byId: {
      'session-old': { id: 'session-old', cwd: '/work/other', retainedBy: { sidebar: 1 } },
      'session-new': { id: 'session-new', cwd: '/work/on-screen', retainedBy: { mainView: 1 } },
    },
  });
  client.apply(modern.ctx);
  modern.injects.forEach((entry) => entry.make());
  const modernSession = (modern.registered[0]!.inject!().session as () => unknown)();
  assert.deepEqual(modernSession, { id: 'session-new', cwd: '/work/on-screen' }, '0.2.0：没有 slot id 的旧调用从主视图捕获会话');

  // 失败翻译：通道没接住（HTTP 405）时必须给出"宿主半没上线"那句人话。
  const failing = fakeCtx();
  failing.fail(new Error('transport failure for /pro-tester/state: HTTP 405'));
  client.apply(failing.ctx);
  failing.injects.forEach((entry) => entry.make());
  const failingCall = failing.registered[0]!.inject!().call as (endpoint: string) => Promise<unknown>;
  await assert.rejects(() => failingCall('pro-tester/state'), /宿主半没有上线/);

  // 宿主如实回了错误信封：原样抛出宿主那句话（不吞、不换文案）。
  const refused = fakeCtx();
  refused.reply({ ok: false, error: { message: '还没有 run' } });
  client.apply(refused.ctx);
  refused.injects.forEach((entry) => entry.make());
  const refusedCall = refused.registered[0]!.inject!().call as (endpoint: string) => Promise<unknown>;
  await assert.rejects(() => refusedCall('pro-tester/state'), /还没有 run/);
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

test('面板里的端点名只认唯一名单：写错一个字母，这条就红', () => {
  const files = [...walk(join(SRC, 'pro-tester', 'panel')), join(SRC, 'client.tsx')].filter((file) => /\.(ts|tsx)$/.test(file));
  const used = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\b(?:call|act)\(\s*'(pro-tester\/[a-z-]+)'/g)) used.add(match[1]!);
  }
  assert.ok(used.size >= 8, `面板至少要从 8 个端点取数——只找到 ${used.size} 个，扫描规则坏了？`);
  const unknown = [...used].filter((name) => !(PANEL_ENDPOINTS as readonly string[]).includes(name));
  assert.deepEqual(unknown, [], `面板写了不在名单里的端点（宿主只会回 Unknown endpoint）：${unknown.join('、')}`);
  // 名单里的每个端点都要有面板调用方：有实现、有测试、唯独没人用的端点（真发现 f_9a5801fd）要能被这条抓到。
  const unused = [...PANEL_ENDPOINTS].filter((name) => !used.has(name));
  assert.deepEqual(unused, [], `端点没有任何面板调用方（要么接线，要么删掉）：${unused.join('、')}`);
});

test('端点名单与宿主实现表是同一份（不是两处各写一遍）', async () => {
  const router = await import('../src/pro-tester/panel-rpc/router.js');
  assert.deepEqual([...router.PANEL_ENDPOINTS].sort(), [...PANEL_ENDPOINTS].sort(), '客户端名单与宿主实现表必须逐条一致');
});

function clientLogs() {
  return (globalThis as unknown as { __dshDiagLogs: Map<string, { clear(): void; list(): { level: string; scope: string; data?: Record<string, unknown> }[] }> }).__dshDiagLogs.get('pro-tester-client')!;
}

test('传输失败在共享入口留下脱敏错误、会话、端点及耗时，并保持抛错', async () => {
  const client = loadClient();
  assert.ok(client);
  const host = fakeCtx();
  host.fail(new Error('TRANSPORT_OFFLINE apiKey=very-secret-value'));
  client.apply(host.ctx);
  host.injects.forEach((entry) => entry.make());
  const call = host.registered[0]!.inject!().call as (endpoint: string) => Promise<unknown>;
  clientLogs().clear();
  await assert.rejects(call('pro-tester/watch'), /TRANSPORT_OFFLINE/);
  const entry = clientLogs().list().find((entry) => entry.level === 'warn' && entry.scope === 'rpc');
  assert.ok(entry);
  assert.equal(entry.data?.endpoint, 'pro-tester/watch');
  assert.equal(entry.data?.sessionId, 'session-1');
  assert.equal(typeof entry.data?.ms, 'number');
  assert.equal(entry.data?.name, 'Error');
  assert.match(String(entry.data?.stack), /TRANSPORT_OFFLINE/);
  assert.match(String(entry.data?.error), /<redacted>/);
  assert.ok(!JSON.stringify(clientLogs().list()).includes('very-secret-value'));
});

test('会话快照故障保留阶段证据并阻止会话级无身份 RPC；固定身份与全局设置页仍可用', async () => {
  const client = loadClient();
  assert.ok(client);
  const host = fakeCtx();
  client.apply(host.ctx);
  host.injects.forEach((entry) => entry.make());
  const pinned = host.registered[0]!.inject!().call as (endpoint: string) => Promise<unknown>;
  const watchCall = host.registered.find((entry) => entry.id === 'pro-tester-watch')!.inject!().call as (endpoint: string) => Promise<unknown>;
  const settings = host.registered.find((entry) => entry.name === 'settings.section')!.inject!().call as (endpoint: string) => Promise<unknown>;
  host.ctx.sessions.list.getSnapshot = () => { throw new Error('SNAPSHOT_OFFLINE token=very-secret-value'); };
  clientLogs().clear();
  await assert.rejects(watchCall('pro-tester/watch'), /SNAPSHOT_OFFLINE/);
  assert.equal(host.rpcCalls.length, 0);
  assert.throws(() => host.registered[0]!.inject!(), /SNAPSHOT_OFFLINE/);
  const entries = clientLogs().list();
  assert.ok(entries.some((entry) => entry.level === 'warn' && entry.data?.stage === 'session-snapshot' && String(entry.data.error).includes('SNAPSHOT_OFFLINE') && String(entry.data.stack).includes('SNAPSHOT_OFFLINE')));
  assert.ok(!JSON.stringify(entries).includes('very-secret-value'));
  // 全局设置页使用基础 call，不耦合当前会话快照：即使快照异常也照常可用。
  await settings('pro-tester/settings');
  assert.deepEqual(host.rpcCalls.at(-1), ['/pro-tester', 'pro-tester/settings', {}]);
  await pinned('pro-tester/state');
  assert.deepEqual(host.rpcCalls.at(-1), ['/pro-tester', 'pro-tester/state', { sessionId: 'session-1' }]);
  host.ctx.sessions.list.getSnapshot = () => ({});
  clientLogs().clear();
  await watchCall('pro-tester/watch');
  assert.ok(!clientLogs().list().some((entry) => entry.scope === 'session'), '正常无会话不能误报快照故障');
});
