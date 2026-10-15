/** 缺口用例：入口层（真产物 lib/client.js）从没走过「容器在」那条路——现有入口测试的假 ctx 里 get 永远回 undefined。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require_ = createRequire(import.meta.url);
const BUNDLE = fileURLToPath(new URL('../../lib/client.js', import.meta.url));
const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] as { id: string; title: string }[] };

test('容器已在：入口只注册段，不往 conversation.input.dock 里塞兜底芯片', async (t) => {
  if (!existsSync(BUNDLE)) return t.skip('还没跑 npm run build');
  const scope = globalThis as { window?: unknown };
  let spec: { factory?: (req: (id: string) => unknown) => { apply: (ctx: unknown) => void } } | undefined;
  scope.window = { __ModuleLoader__: { load: (loaded: typeof spec) => { spec = loaded; } } };
  try { require_(BUNDLE); } finally { delete scope.window; }
  const injected: string[] = []; const registered: { label: string }[] = []; const unload: (() => void)[] = [];
  t.after(() => unload.forEach((fn) => fn())); // ctx.effect 的注销要收：不收的话 5 秒轮询会把进程拽住
  const bar = { register: (item: { label: string }) => { registered.push(item); return () => undefined; }, update: () => true };
  spec!.factory!(require_).apply({
    slots: { inject: (name: string) => { injected.push(name); }, register: () => undefined },
    connection: { rpc: { call: async () => ({ ok: true, value: watching }) } },
    sessions: { list: { getSnapshot: () => ({}) } },
    get: (name: string) => (name === 'inputStatusBar' ? bar : undefined),
    effect: (fn: () => unknown) => { const stop = fn(); unload.push(typeof stop === 'function' ? (stop as () => void) : () => undefined); return stop; },
  } as never);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(injected.includes('conversation.input.dock'), false, '容器在：不该再挂兜底芯片');
  assert.deepEqual(registered.map((item) => item.label), ['修复中'], '修复进度要以段的形式注册到容器里');
});
