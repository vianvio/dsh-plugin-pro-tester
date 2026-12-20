// @purpose 端到端场景 sc_mx0ik7p1_1（修复监督与状态栏联动）：校验真实产物入口、状态条容器接管/兜底/延迟竞态/切换回收，以及从 pro-tester/fix 到催办留痕、未决停机（发消息/中断）、全部归宿完成、菜单与兜底芯片展示和清空撤段的闭环（与 test/client-entry.test.ts 分工：后者测会话身份、视图隔离与全局设置）
// @scenario sc_mx0ik7p1_1
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/client-container-branch.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { Context } from '@deepseek-ai/cordis';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import '../../../test/helpers/scratch.js';
import { scanManagedSuite } from '../../../src/pro-tester/analysis/suite-scan.js';
import { installFixLoop } from '../../../src/pro-tester/host/fix-loop.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { FixWatchItem } from '../../../src/pro-tester/panel/watch-item.js';
import { FixWatchMenu } from '../../../src/pro-tester/panel/watch-menu.js';
import { WATCH_POLL_MS, type WatchSummary } from '../../../src/pro-tester/panel/watch-segment.js';
import { createRun, recordFinding } from '../../../src/pro-tester/persistence/mutations.js';
import { RunStores } from '../../../src/pro-tester/persistence/stores.js';

const CLIENT_BUNDLE = new URL('../../../lib/client.js', import.meta.url);
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

type SegmentRecord = {
  id: string;
  label?: string;
  status?: string;
  tone?: string;
  menu?: () => unknown;
};

type LogEntry = { message: string; data?: Record<string, unknown> };

function loadClientBundle(): { apply: (ctx: unknown) => void } | null {
  if (!existsSync(CLIENT_BUNDLE)) return null;
  const source = readFileSync(CLIENT_BUNDLE, 'utf8');
  let spec: { id?: string; factory?: (req: (id: string) => unknown) => { apply?: unknown } } | undefined;
  let loadCalls = 0;
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevLoader = g.__ModuleLoader__;
  const loader = {
    load: (entry: typeof spec) => {
      loadCalls += 1;
      spec = entry;
    },
  };
  g.__ModuleLoader__ = loader;
  g.window = g;
  try {
    runInThisContext(source, { filename: 'lib/client.js' });
  } finally {
    if (prevLoader === undefined) delete g.__ModuleLoader__;
    else g.__ModuleLoader__ = prevLoader;
    if (prevWin === undefined) delete g.window;
    else g.window = prevWin;
  }
  assert.equal(loadCalls, 1, '已读取的 lib/client.js 必须通过 window.__ModuleLoader__.load 注册 1 次');
  assert.equal(spec?.id, 'dsh-plugin-pro-tester', '产物 id 必须与包名逐字相同（DSH 按它认插件）');
  assert.ok(typeof spec?.factory === 'function', 'lib/client.js 必须注册可调用的模块工厂');
  const req = createRequire(import.meta.url);
  const mod = spec.factory((id) => req(id));
  assert.equal(typeof mod?.apply, 'function', '客户端模块工厂必须导出可调用的 apply');
  return mod as { apply: (ctx: unknown) => void };
}

function makeStatusBar() {
  const segments = new Map<string, SegmentRecord>();
  const api = {
    register(item: SegmentRecord) {
      segments.set(item.id, item);
      return () => { segments.delete(item.id); };
    },
    update(id: string, patch: Partial<SegmentRecord>) {
      const current = segments.get(id);
      if (!current) return false;
      segments.set(id, { ...current, ...patch });
      return true;
    },
  };
  return { segments, api };
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`等待超时：${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

function makeTempRepo(t: test.TestContext, prefix: string): string {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  return repo;
}

test('容器已上线：client.apply 不注册兜底芯片 pro-tester-watch，卸载时清理段', async (t) => {
  const client = loadClientBundle();
  if (!client) return t.skip('未构建 lib/client.js');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const slots: { name: string; id: string }[] = [];
  const bar = makeStatusBar();
  const disposers: (() => void)[] = [];
  t.after(() => { for (const off of disposers.splice(0)) off(); });
  const ctx = {
    get: (name: string) => (name === 'inputStatusBar' ? bar.api : undefined),
    effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    slots: {
      inject: (_name: string, cb: () => unknown) => { cb(); return () => {}; },
      register: (meta: { name: string; id: string }) => { slots.push(meta); return () => {}; },
    },
    sessions: { list: { getSnapshot: () => ({ current: 's-1', byId: { 's-1': { cwd: process.cwd() } } }) } },
    connection: { rpc: { call: async () => ({ ok: true, value: { state: 'watching', pending: 1, total: 2, items: [], since: 1, nudges: 0 } }) } },
  };

  client.apply(ctx);
  await new Promise(setImmediate);
  assert.equal(slots.some((s) => s.id === 'pro-tester-watch'), false, '容器已存在时绝不注册兜底芯片 pro-tester-watch');
  assert.equal(bar.segments.size, 1, '修复进行中应在状态条容器注册 1 个段');
  const seg = bar.segments.get('pro-tester-fix');
  assert.equal(seg?.label, '修复中');
  assert.equal(seg?.status, '剩 1/2');
  assert.equal(typeof seg?.menu, 'function');

  for (const off of disposers.splice(0)) off();
  assert.equal(bar.segments.size, 0, '卸载后容器中的段必须归零');
});

test('容器缺席：client.apply 注册兜底芯片 pro-tester-watch，容器后上线时撤掉兜底芯片', async (t) => {
  const client = loadClientBundle();
  if (!client) return t.skip('未构建 lib/client.js');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const activeSlots = new Set<string>();
  const bar = makeStatusBar();
  const disposers: (() => void)[] = [];
  t.after(() => { for (const off of disposers.splice(0)) off(); });
  let attachBar!: (scope: unknown) => void;
  const ctx = {
    get: () => undefined,
    inject: (_names: string[], cb: (scope: unknown) => void) => { attachBar = cb; },
    effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    slots: {
      inject: (_name: string, cb: () => unknown) => { cb(); return () => {}; },
      register: (meta: { id: string }) => { activeSlots.add(meta.id); return () => { activeSlots.delete(meta.id); }; },
    },
    sessions: { list: { getSnapshot: () => ({ current: 's-2', byId: { 's-2': { cwd: process.cwd() } } }) } },
    connection: { rpc: { call: async () => ({ ok: true, value: { state: 'watching', pending: 1, total: 1, items: [], since: 1, nudges: 0 } }) } },
  };

  client.apply(ctx);
  assert.equal(activeSlots.has('pro-tester-watch'), true, '无容器时应挂出兜底芯片');

  attachBar({
    inputStatusBar: bar.api,
    effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
  });
  await new Promise(setImmediate);
  assert.equal(activeSlots.has('pro-tester-watch'), false, '容器上线后兜底芯片必须立刻撤下');
  assert.equal(bar.segments.size, 1);

  for (const off of disposers.splice(0)) off();
  assert.equal(bar.segments.size, 0);
});

test('容器延迟上线竞态：容器先接管后 dock 槽位才就绪，绝不再冒出重复兜底芯片', async (t) => {
  const client = loadClientBundle();
  if (!client) return t.skip('未构建 lib/client.js');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const delayedDockCbs: (() => void)[] = [];
  const activeSlots = new Set<string>();
  const disposers: (() => void)[] = [];
  t.after(() => { for (const off of disposers.splice(0)) off(); });
  let attachBar!: (scope: unknown) => void;
  const ctx = {
    get: () => undefined,
    inject: (_names: string[], cb: (scope: unknown) => void) => { attachBar = cb; },
    effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    slots: {
      inject: (name: string, cb: () => void) => {
        if (name === 'conversation.input.dock') delayedDockCbs.push(cb);
        else cb();
        return () => {};
      },
      register: (meta: { id: string }) => { activeSlots.add(meta.id); return () => { activeSlots.delete(meta.id); }; },
    },
    sessions: { list: { getSnapshot: () => ({ current: 's-3', byId: { 's-3': { cwd: process.cwd() } } }) } },
    connection: { rpc: { call: async () => ({ ok: true, value: null }) } },
  };

  client.apply(ctx);
  attachBar({
    inputStatusBar: { register: () => () => {}, update: () => true },
    effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
  });
  for (const cb of delayedDockCbs) cb();
  assert.equal(activeSlots.has('pro-tester-watch'), false, '容器已接管后延迟触发的 dock inject 不得再注册兜底芯片');
});

test('sc_mx0ik7p1_1：开始修复武装监督 → 状态条段/菜单/兜底芯片联动 → 未决催办留痕 → 全部归宿完成并清空撤段', async (t) => {
  const client = loadClientBundle();
  if (!client) return t.skip('未构建 lib/client.js');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const sessionId = 'sc-watch-main';
  const repo = makeTempRepo(t, 'e2e-sc-watch-');
  const stores = new RunStores({ log: () => undefined });
  const store = stores.for(sessionId);
  const run = createRun('修复监督与状态栏联动', { paths: ['src'], repo });
  const f1 = recordFinding(run, { title: '容器切换残留', kind: 'bug', severity: 'major', area: 'watch', where: 'watch-wire.tsx:110', cause: '未清理旧段', source: 't1', evidence: { command: 'pwd', output: repo } }).finding;
  const f2 = recordFinding(run, { title: '菜单进度过期', kind: 'bug', severity: 'minor', area: 'watch', where: 'watch-menu.tsx:30', cause: '未刷新', source: 't2', evidence: { command: 'pwd', output: repo } }).finding;
  store.set(run);
  await store.persist();

  const loopLogs: LogEntry[] = [];
  const deps = {
    storeFor: (sid?: string) => stores.for(sid),
    reportFile: reportFileIo,
    cwd: repo,
    notifyMainSession: () => ({ ok: true, woke: true, messageId: 'msg-fix-main' }),
    log: () => undefined,
    logWarn: () => undefined,
  };

  const started = await handlePanelEndpoint('pro-tester/fix', { sessionId }, deps as never);
  assert.equal(started.ok, true, started.error?.message ?? '');

  const cordis = new Context();
  const agent = { id: sessionId, steer: t.mock.fn() };
  const stopTurn = () => (cordis as any).serial('agent/turn-stopping', { agent, signal: new AbortController().signal });
  const reg = installFixLoop(cordis, {
    storeFor: (sid) => stores.for(sid),
    agents: () => ({ get: (id: string) => (id === sessionId ? agent : undefined) }),
    enabled: () => true,
    log: (message, data) => loopLogs.push({ message, ...(data ? { data } : {}) }),
    logWarn: (message, data) => loopLogs.push({ message, ...(data ? { data } : {}) }),
  });
  assert.equal(reg.registered, true);

  const bar = makeStatusBar();
  const disposers: (() => void)[] = [];
  t.after(() => { for (const off of disposers.splice(0)) off(); });
  client.apply({
    get: (name: string) => (name === 'inputStatusBar' ? bar.api : undefined),
    effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    slots: { inject: (_name: string, cb: () => unknown) => { cb(); return () => {}; }, register: () => () => {} },
    sessions: { list: { getSnapshot: () => ({ current: sessionId, byId: { [sessionId]: { cwd: repo } } }) } },
    connection: { rpc: { call: async (_ch: string, endpoint: string, payload: unknown) => handlePanelEndpoint(endpoint, payload, deps as never) } },
  });

  await waitFor(() => bar.segments.get('pro-tester-fix')?.status === '剩 2/2', '状态条首次展示剩 2/2');
  assert.equal(bar.segments.get('pro-tester-fix')?.label, '修复中');
  assert.equal(bar.segments.get('pro-tester-fix')?.tone, 'running');

  const initialWatch = await handlePanelEndpoint('pro-tester/watch', { sessionId }, deps as never);
  assert.equal(initialWatch.ok, true);
  const summary = initialWatch.value as WatchSummary;
  const menuHtml = renderToStaticMarkup(createElement(FixWatchMenu, { call: async () => summary, initial: summary }));
  assert.match(menuHtml, /还没结论的 2 条/);
  assert.match(menuHtml, new RegExp(f1.id));
  const chipHtml = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => summary, initial: summary, initialOpen: true }));
  assert.match(chipHtml, /修复中/);
  assert.match(chipHtml, /剩 2\/2/);
  assert.match(chipHtml, /还没归宿的 2 条/);

  await stopTurn();
  assert.equal(agent.steer.mock.callCount(), 1, '未决时必须 steer 催办');
  assert.equal(store.current()!.fixLoop?.nudges, 1);
  assert.ok(loopLogs.some((entry) => entry.message.includes('催办') && entry.data?.pending === 2 && entry.data?.attempt === 1), '催办日志必须记录 pending 与 attempt');
  assert.ok(store.current()!.events.some((ev) => ev.message.includes('第 1 次拦截') && ev.data?.pending === 2 && ev.data?.attempt === 1));

  await store.mutate((r) => {
    r.checklist = { results: { [f1.id]: { status: 'fixed', at: Date.now() } } };
  });
  t.mock.timers.tick(WATCH_POLL_MS);
  await waitFor(() => bar.segments.get('pro-tester-fix')?.status === '剩 1/2', '解决一条后状态条更新为剩 1/2');

  await store.mutate((r) => {
    r.checklist = { results: { [f1.id]: { status: 'fixed', at: Date.now() }, [f2.id]: { status: 'wontfix', at: Date.now(), note: '已核对' } } };
  });
  await stopTurn();
  assert.equal(store.current()!.fixLoop?.state, 'finished');
  assert.equal(store.current()!.fixLoop?.stopReason, 'all-resolved');
  t.mock.timers.tick(WATCH_POLL_MS);
  await waitFor(() => bar.segments.get('pro-tester-fix')?.label === '修复完成', '全部写回归宿后状态条更新为修复完成');
  assert.equal(bar.segments.get('pro-tester-fix')?.tone, 'pass');

  const cleared = await handlePanelEndpoint('pro-tester/clear', { sessionId }, deps as never);
  assert.equal(cleared.ok, true);
  t.mock.timers.tick(WATCH_POLL_MS);
  await waitFor(() => bar.segments.size === 0, '清空 run 后 watch 回 null 并自动撤段');
});

test('sc_mx0ik7p1_1：发消息（忽略自身工单）与中断停机均不误报完成，容器切换干净回收', async (t) => {
  const client = loadClientBundle();
  if (!client) return t.skip('未构建 lib/client.js');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const repo = makeTempRepo(t, 'e2e-sc-watch-stop-');
  const stores = new RunStores({ log: () => undefined });
  const msgSession = 'sc-watch-user-msg';
  const intSession = 'sc-watch-interrupt';
  const deps = {
    storeFor: (sid?: string) => stores.for(sid),
    reportFile: reportFileIo,
    cwd: repo,
    notifyMainSession: () => ({ ok: true, woke: true, messageId: 'own-fix-msg' }),
    log: () => undefined,
    logWarn: () => undefined,
  };

  for (const sid of [msgSession, intSession]) {
    const store = stores.for(sid);
    const run = createRun(`停机校验-${sid}`, { paths: ['src'], repo });
    recordFinding(run, { title: '未决问题', kind: 'bug', severity: 'major', area: 'watch', where: 'a.ts:1', cause: '未修', source: 't1', evidence: { command: 'pwd', output: repo } });
    store.set(run);
    await store.persist();
    const res = await handlePanelEndpoint('pro-tester/fix', { sessionId: sid }, deps as never);
    assert.equal(res.ok, true, res.error?.message ?? '');
  }

  const cordis = new Context();
  const msgAgent = { id: msgSession, steer: t.mock.fn() };
  const intAgent = { id: intSession, steer: t.mock.fn() };
  installFixLoop(cordis, {
    storeFor: (sid) => stores.for(sid),
    agents: () => ({ get: (id: string) => (id === msgSession ? msgAgent : id === intSession ? intAgent : undefined) }),
    enabled: () => true,
    log: () => undefined,
    logWarn: () => undefined,
  });

  // 忽略「开始修复」自身投递的消息
  const ownDecision = await (cordis as any).waterfall(
    'agent/pre-step',
    { agent: msgAgent, messages: [{ id: 'own-fix-msg', role: 'user', source: { kind: 'user' } }] },
    async () => ({ kind: 'enter', messages: [] }),
  );
  assert.equal(ownDecision.kind, 'enter');
  assert.equal(stores.for(msgSession).current()!.fixLoop?.state, 'watching', '自身工单消息不得误解除监督');

  // 真正的用户新消息 -> 立即停止，不误报完成
  const userDecision = await (cordis as any).waterfall(
    'agent/pre-step',
    { agent: msgAgent, messages: [{ id: 'user-followup', role: 'user', source: { kind: 'user' } }] },
    async () => ({ kind: 'enter', messages: [] }),
  );
  assert.equal(userDecision.kind, 'enter');
  assert.equal(stores.for(msgSession).current()!.fixLoop?.state, 'stopped');
  assert.equal(stores.for(msgSession).current()!.fixLoop?.stopReason, 'user-message');

  // 中断信号 -> 立即停止，绝不 steer
  const aborted = new AbortController();
  aborted.abort();
  await (cordis as any).serial('agent/turn-stopping', { agent: intAgent, signal: aborted.signal });
  assert.equal(intAgent.steer.mock.callCount(), 0);
  assert.equal(stores.for(intSession).current()!.fixLoop?.state, 'stopped');
  assert.equal(stores.for(intSession).current()!.fixLoop?.stopReason, 'interrupted');

  // 真实客户端挂载到无容器 → 依次接入两个容器实例：展示停机未决文案且旧 scope 回收不影响新容器
  let activeSession = msgSession;
  let attachBar!: (scope: unknown) => void;
  const disposers: (() => void)[] = [];
  t.after(() => { for (const off of disposers.splice(0)) off(); });
  const activeSlots = new Set<string>();
  client.apply({
    get: () => undefined,
    inject: (_names: string[], cb: (scope: unknown) => void) => { attachBar = cb; },
    effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    slots: {
      inject: (_name: string, cb: () => unknown) => { cb(); return () => {}; },
      register: (meta: { id: string }) => { activeSlots.add(meta.id); return () => { activeSlots.delete(meta.id); }; },
    },
    sessions: { list: { getSnapshot: () => ({ current: activeSession, byId: { [activeSession]: { cwd: repo } } }) } },
    connection: { rpc: { call: async (_ch: string, endpoint: string, payload: unknown) => handlePanelEndpoint(endpoint, payload, deps as never) } },
  });
  assert.equal(activeSlots.has('pro-tester-watch'), true);

  const first = makeStatusBar();
  const second = makeStatusBar();
  let detachFirst!: () => void;
  attachBar({ inputStatusBar: first.api, effect: (fn: () => (() => void) | void) => { detachFirst = fn() as () => void; } });
  await waitFor(() => first.segments.get('pro-tester-fix')?.label === '修复已停', '用户发消息停机应显示修复已停');
  assert.equal(activeSlots.has('pro-tester-watch'), false);
  assert.equal(first.segments.get('pro-tester-fix')?.status, '会话收到新消息');
  assert.equal(first.segments.get('pro-tester-fix')?.tone, 'idle');

  const stoppedWatch = await handlePanelEndpoint('pro-tester/watch', { sessionId: msgSession }, deps as never);
  const stoppedSummary = stoppedWatch.value as WatchSummary;
  assert.match(renderToStaticMarkup(createElement(FixWatchMenu, { call: async () => stoppedSummary, initial: stoppedSummary })), /修复监督已暂停，还有 1 条未写回归宿/);
  assert.match(renderToStaticMarkup(createElement(FixWatchItem, { call: async () => stoppedSummary, initial: stoppedSummary, initialOpen: true })), /会话收到新消息/);

  activeSession = intSession;
  attachBar({ inputStatusBar: second.api, effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); } });
  await waitFor(() => second.segments.get('pro-tester-fix')?.status === '修复被中断', '中断停机应显示修复被中断');
  assert.equal(first.segments.size, 0, '切换容器后旧容器段必须撤销');
  assert.equal(second.segments.get('pro-tester-fix')?.label, '修复已停');
  assert.equal(second.segments.get('pro-tester-fix')?.tone, 'idle');

  detachFirst();
  assert.equal(second.segments.size, 1, '旧 scope 回收不得撤掉新容器的段');
  for (const off of disposers.splice(0)) off();
  assert.equal(second.segments.size, 0, '卸载后新容器段必须归零');
});

test('sc_mx0ik7p1_1：正式套件扫描可识别当前文件的 @purpose 与已确认 @scenario', () => {
  const gov = JSON.parse(readFileSync(join(REPO_ROOT, '.pro-tester/governance.json'), 'utf8')) as {
    scenarios: { id: string; status: string }[];
  };
  const scenario = gov.scenarios.find((item) => item.id === 'sc_mx0ik7p1_1');
  assert.equal(scenario?.status, 'confirmed', 'sc_mx0ik7p1_1 必须在 governance.json 中处于已确认状态');

  const entry = scanManagedSuite(REPO_ROOT).cases.find(
    (item) => item.path === '.pro-tester/cases/e2e/client-container-branch.test.ts',
  );
  assert.ok(entry, '扫描器必须识别 client-container-branch.test.ts');
  assert.equal(entry.kind, 'e2e');
  assert.equal(entry.missingHeader, false);
  assert.equal(entry.scenarioId, 'sc_mx0ik7p1_1');
  assert.ok(entry.tests > 0 && entry.asserts > 0);
});
