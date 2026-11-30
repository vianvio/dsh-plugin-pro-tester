import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../src/pro-tester/panel/watch-wire.js';

const summary = { state: 'watching', pending: 1, total: 1, items: [], since: 1, nudges: 0 };

for (const rootFirst of [false, true]) test(`容器延迟上线：两种卸载顺序均清理，卸载后拒绝重连 rootFirst=${rootFirst}`, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const roots: (() => void)[] = [], scopes: (() => void)[] = [];
  let attach!: (scope: any) => void;
  let fallback = 0;
  const segments = new Map<string, unknown>();
  const api = { register(item: { id: string }) { segments.set(item.id, item); return () => { segments.delete(item.id); }; }, update() { return true; } };
  let rpcCalls = 0;
  const wire = wireWatch({
    ctx: {
      get: () => undefined,
      inject: (_names, callback) => { attach = callback; },
      effect: (make) => { roots.push(make() as () => void); },
    },
    call: async () => { rpcCalls += 1; return summary; },
    registerFallback: () => { fallback++; return () => { fallback--; }; },
  });
  t.after(() => roots.forEach((off) => off()));
  await new Promise(setImmediate);
  assert.equal(fallback, 1);
  assert.equal(rpcCalls, 0, '兜底芯片模式不与 FixWatchItem 双倍轮询 RPC');
  attach({ inputStatusBar: api, effect: (make: () => unknown) => scopes.push(make() as () => void) });
  await new Promise(setImmediate);
  assert.equal(fallback, 0);
  assert.equal(segments.size, 1);
  for (const list of rootFirst ? [roots, scopes] : [scopes, roots]) list.forEach((off) => off());
  assert.equal(segments.size, 0);
  wire.attachToContainer(api);
  attach({ inputStatusBar: api, effect: () => assert.fail('卸载后不得新建 scope') });
  assert.equal(segments.size, 0);
});

test('容器实例切换撤销旧段；旧 scope 清理不会撤掉新容器的段', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let stop!: () => void;
  let attach!: (scope: any) => void;
  const makeApi = () => {
    const segments = new Map<string, unknown>();
    return { segments, register(item: { id: string }) { segments.set(item.id, item); return () => { segments.delete(item.id); }; }, update() { return true; } };
  };
  wireWatch({ ctx: { get: () => undefined, inject: (_names, callback) => { attach = callback; }, effect: (make) => { stop = make() as () => void; } }, call: async () => summary, registerFallback: () => () => {} });
  t.after(() => stop());
  await new Promise(setImmediate);
  const first = makeApi(), second = makeApi();
  let detachFirst!: () => void;
  attach({ inputStatusBar: first, effect: (make: () => unknown) => { detachFirst = make() as () => void; } });
  await new Promise(setImmediate);
  assert.equal(first.segments.size, 1);
  attach({ inputStatusBar: second, effect: () => {} });
  await new Promise(setImmediate);
  assert.equal(first.segments.size, 0);
  assert.equal(second.segments.size, 1);
  detachFirst();
  assert.equal(second.segments.size, 1);
  stop();
  assert.equal(second.segments.size, 0);
});
