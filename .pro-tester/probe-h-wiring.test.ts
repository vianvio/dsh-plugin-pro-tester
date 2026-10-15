import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { wireWatch } from '../src/pro-tester/panel/watch-wire.js';

const req = createRequire(import.meta.url.replace(/\.ts$/, '.cjs'));
let container: any;
globalThis.window = { __ModuleLoader__: { load: (spec: any) => { container = spec.factory(req); } } } as never;
await import('/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js');

const SUMMARY = { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [{ id: 'f_a', title: 'A' }] };

test('容器在：段注册进容器、兜底一次都没上（这条路的第一个用例）', async () => {
  const bar = container.createStatusBar();
  let fallbackRegistrations = 0;
  let stopPoll: (() => void) | undefined;
  wireWatch({
    ctx: { get: () => bar, inject: () => {}, effect: (fn: () => unknown) => { stopPoll = fn() as () => void; } } as never,
    call: async () => SUMMARY as never,
    registerFallback: () => { fallbackRegistrations += 1; return () => {}; },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  stopPoll?.();
  console.log('BAR=', JSON.stringify(bar.list().map((i: any) => `${i.id}:${i.label} ${i.status}`)), 'FALLBACK=', fallbackRegistrations);
  assert.equal(bar.list().length, 1, '容器在：段要注册进容器');
  assert.equal(bar.list()[0].id, 'pro-tester-fix');
  assert.equal(fallbackRegistrations, 0, '容器在：兜底芯片一次都不该注册（否则同一个位置上两份东西）');
});
