// @purpose 客户端入口与状态条容器分支：容器已上线时不向 conversation.input.dock 塞入兜底芯片 pro-tester-watch，容器卸载后再按生命周期回收（与 test/client-entry.test.ts 分工：后者测会话身份与全局设置）
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/client-container-branch.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';

function loadClientBundle() {
  const path = new URL('../../../lib/client.js', import.meta.url);
  if (!existsSync(path)) return null;
  let captured: ((req: (id: string) => unknown) => Record<string, unknown>) | undefined;
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevLoader = g.__ModuleLoader__;
  const loader = { load: (entry: { factory: typeof captured }) => { captured = entry.factory; } };
  g.__ModuleLoader__ = loader;
  g.window = g;
  try {
    runInThisContext(readFileSync(path, 'utf8'), { filename: 'lib/client.js' });
  } finally {
    if (prevLoader === undefined) delete g.__ModuleLoader__;
    else g.__ModuleLoader__ = prevLoader;
    if (prevWin === undefined) delete g.window;
    else g.window = prevWin;
  }
  const req = createRequire(import.meta.url);
  return captured ? (captured((id) => req(id)) as { apply: (ctx: unknown) => void }) : null;
}

test('容器已上线：client.apply 不注册兜底芯片 pro-tester-watch，卸载时清理段', async (t) => {
  const client = loadClientBundle();
  if (!client) return t.skip('未构建 lib/client.js');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const slots: { name: string; id: string }[] = [];
  const segments = new Map<string, unknown>();
  const disposers: (() => void)[] = [];
  const inputStatusBar = {
    register(item: { id: string }) {
      segments.set(item.id, item);
      return () => { segments.delete(item.id); };
    },
    update() { return true; },
  };
  const ctx = {
    get: (name: string) => (name === 'inputStatusBar' ? inputStatusBar : undefined),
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
  assert.equal(segments.size, 1, '修复进行中应在状态条容器注册 1 个段');

  for (const off of disposers) off();
  assert.equal(segments.size, 0, '卸载后容器中的段必须归零');
});

test('容器缺席：client.apply 注册兜底芯片 pro-tester-watch，容器后上线时撤掉兜底芯片', async (t) => {
  const client = loadClientBundle();
  if (!client) return t.skip('未构建 lib/client.js');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const activeSlots = new Set<string>();
  const segments = new Map<string, unknown>();
  const disposers: (() => void)[] = [];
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
    inputStatusBar: {
      register(item: { id: string }) { segments.set(item.id, item); return () => { segments.delete(item.id); }; },
      update() { return true; },
    },
    effect: (fn: () => (() => void) | void) => { const d = fn(); if (typeof d === 'function') disposers.push(d); },
  });
  await new Promise(setImmediate);
  assert.equal(activeSlots.has('pro-tester-watch'), false, '容器上线后兜底芯片必须立刻撤下');
  assert.equal(segments.size, 1);

  for (const off of disposers) off();
  assert.equal(segments.size, 0);
});

test('容器延迟上线竞态：容器先接管后 dock 槽位才就绪，绝不再冒出重复兜底芯片', async (t) => {
  const client = loadClientBundle();
  if (!client) return t.skip('未构建 lib/client.js');
  t.mock.timers.enable({ apis: ['setInterval'] });

  const delayedDockCbs: (() => void)[] = [];
  const activeSlots = new Set<string>();
  const disposers: (() => void)[] = [];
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
  for (const off of disposers) off();
});
