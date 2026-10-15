/**
 * 探针 5（行为一致性）：把 `watch-wire.tsx` 接到 **profile 里那份真容器**
 * （`dsh-plugin-status-bar/client.js`）上跑，断言它渲染出来的东西。
 *
 * 链路全是真的：真端点 `pro-tester/watch` → 真摘要 → 真接线 → 真容器注册面 → 真容器组件 SSR。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';
import { watchHandlers } from '../../src/pro-tester/panel-rpc/watch-handlers.js';
import { startFixWatch, stopFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';
import { fakeParent } from '../../test/helpers/subagents.js';
import { testWebRecipe } from '../../test/helpers/web-recipe.js';

const CONTAINER = '/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js';
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** 把真容器装起来：返回它的注册面 + 容器组件（`apply` 里注册到 dock 槽位的那个）。 */
function loadContainer() {
  const require = createRequire(import.meta.url);
  let mod: any;
  const win = { __ModuleLoader__: { load: (entry: any) => { mod = entry.factory(require); } } };
  new Function('window', 'require', readFileSync(CONTAINER, 'utf8'))(win, require);
  let component: any;
  mod.apply({
    effect: () => undefined,
    provide: () => undefined,
    slots: { inject: (_n: string, cb: () => void) => cb(), register: (_meta: unknown, comp: unknown) => { component = comp; return () => undefined; } },
  });
  return { bar: mod.getStatusBar(), component };
}

function watchingStore() {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  for (const [id, title] of [['f_a', '第一条'], ['f_b', '第二条'], ['f_c', '已经修好的']] as const) {
    run.findings.push({ id, title, kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  }
  run.checklist = { results: { f_c: { status: 'fixed', at: 1 } } };
  run.fixLoop = startFixWatch({ at: 100 });
  const store = new RunStore(scratchPath(`probe5-${Math.random().toString(36).slice(2)}.json`));
  store.set(run);
  return store;
}

const realCall = (store: RunStore) => async () =>
  watchHandlers['pro-tester/watch']!({ sessionId: 's' } as never, {
    storeFor: () => store, subagents: undefined, resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe, log: () => undefined, logWarn: () => undefined,
  } as never);

/** 用真接线接上真容器；返回手动 tick 轮询的入口。 */
function wire(bar: unknown, call: () => Promise<unknown>, containerReady = true) {
  const ticks: (() => void)[] = [];
  const realSetInterval = globalThis.setInterval;
  const effects: (() => unknown)[] = [];
  const injects: ((scope: unknown) => void)[] = [];
  (globalThis as { setInterval: unknown }).setInterval = (fn: () => void) => { ticks.push(fn); return 1 as never; };
  let wiring;
  try {
    wiring = wireWatch({
      ctx: {
        get: (name: string) => (containerReady && name === 'inputStatusBar' ? bar : undefined),
        inject: (_names: string[], cb: (scope: unknown) => void) => { injects.push(cb); },
        effect: (fn: () => unknown) => { effects.push(fn); },
      } as never,
      call: call as never,
      registerFallback: () => () => undefined,
    });
    effects.forEach((fn) => fn());   // 计时器在替身还装着的时候起来，别留真 interval 拽住进程
  } finally {
    (globalThis as { setInterval: unknown }).setInterval = realSetInterval;
  }
  return { wiring, ticks, injects, effects };
}

const says = (component: unknown, bar: unknown): string =>
  renderToStaticMarkup(React.createElement(component as never, { bar, barLabel: '状态条' } as never));

test('真链路：修复中 → 容器里那一段渲染出「修复中 剩 2/3」', async () => {
  const { bar, component } = loadContainer();
  const store = watchingStore();
  const { ticks } = wire(bar, realCall(store));
  await flush();
  assert.equal(bar.list().length, 1, `容器里应该有 1 段，实际 ${bar.list().length}`);
  const html = says(component, bar);
  assert.match(html, /修复中/, html);
  assert.match(html, /剩 2\/3/, html);
  assert.match(html, /data-status-tone="running"/, html);
  assert.ok(ticks.length === 1, '轮询计时器挂在生命周期上');
});

test('回归网（5f250429 的原始路径）：容器已在 + 第一次读还没回来 → 容器里不该有段、更不该有红字', async () => {
  const { bar, component } = loadContainer();
  const { ticks } = wire(bar, async () => { throw new Error('宿主半没有上线（Unknown endpoint）'); });
  await flush();
  assert.deepEqual(bar.list(), [], '还没点过「开始修复」：读不到不是故障，不该注册任何段');
  assert.equal(says(component, bar), '', '容器没有段时整条不渲染');
});

test('读失败发生在**已经有摘要**之后：状态条应该说出「读不到」，不能继续显示旧的「修复中」', async () => {
  const { bar, component } = loadContainer();
  const store = watchingStore();
  let mode: 'ok' | 'down' = 'ok';
  const call = async () => (mode === 'ok' ? realCall(store)() : Promise.reject(new Error('宿主半没有上线（Unknown endpoint）')));
  const { ticks } = wire(bar, call);
  await flush();
  assert.match(says(component, bar), /修复中/, '第一轮：读到修复，段在');

  mode = 'down';                 // ← 宿主半重启：端点不认了
  ticks[0]!();
  await flush();
  const html = says(component, bar);
  assert.match(html, /读不到/, `宿主读不到了，状态条必须说出来；实际渲染：${html}`);
});

test('容器 register 抛错（段满 16）不该变成未处理的 Promise 拒绝', async () => {
  const { bar } = loadContainer();
  for (let i = 0; i < 16; i += 1) {
    bar.register({ id: `other-${i}`, order: 100 + i, label: `别人 ${i}`, status: '', tone: 'idle', dot: true });
  }
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  try {
    const store = watchingStore();
    wire(bar, realCall(store));
    await flush();
    await flush();
    assert.deepEqual(rejections.map((r) => (r as Error).message), [], '段满时 register 会抛，这一抛必须被接线吃掉（否则每 5 秒一次未处理拒绝）');
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

test('提交信息说「修复做完、清单清空时那一段跟着消失」：真跑一遍看它还挂不挂在状态条上', async () => {
  const { bar, component } = loadContainer();
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.checklist = { results: { f_a: { status: 'fixed', at: 2 } } };
  run.fixLoop = stopFixWatch(startFixWatch({ at: 100 }), { reason: 'all-resolved', note: '清单里每条都有归宿' }, 'finished');
  const store = new RunStore(scratchPath(`probe5-fin-${Math.random().toString(36).slice(2)}.json`));
  store.set(run);
  const { ticks } = wire(bar, realCall(store));
  await flush();
  console.log('[探针5] 修复完成之后 /watch 回的摘要：', JSON.stringify(await realCall(store)()));
  console.log('[探针5] 修复完成之后状态条渲染：', says(component, bar));
  assert.equal(bar.list().length, 0, `修复已完成：那一段该跟着消失（提交信息与"没有修复就不占位"的口径），实际还剩：${JSON.stringify(bar.list())}`);
});
