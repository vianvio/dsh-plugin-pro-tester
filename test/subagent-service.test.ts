/**
 * 子代理服务的**跨版本归一化**：0.2.0 的 `start(name, request)` 与 0.2.1 的
 * `startActivation({provider, label, request, signal, delivery})` 必须被认成同一个接缝。
 *
 * 这条测试守的是那次真实兼容事故：0.2.1 删掉 `start` 之后，插件的
 * `typeof service.start === 'function'` 把一台有子代理的宿主判成"没有 subagents 服务"，
 * 不抛错、不红，只是**一个探针都派不出去**。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { subagentsOf } from '../src/pro-tester/host/services.js';

const ctxOf = (service: unknown) => ({ get: (name: string) => (name === 'subagents' ? service : undefined) }) as never;

test('subagentsOf：0.2.0 的 start 原样透传（不改变旧宿主的语义）', async () => {
  const calls: { name: string; request: unknown }[] = [];
  const raw = {
    list: () => ['spawn'],
    start(name: string, request: unknown) {
      calls.push({ name, request });
      return Promise.resolve({ id: 'c1', result: Promise.resolve({ structured: { ok: true } }), dispose: async () => undefined });
    },
  };
  const seam = subagentsOf(ctxOf(raw));
  assert.ok(seam, '0.2.0 形状必须被认出来');
  assert.deepEqual(seam.list(), ['spawn']);
  assert.equal(seam.platform, raw, '常驻/控制那条腿要能拿回平台原对象');

  const child = await seam.start('spawn', { prompt: [{ type: 'text', text: 'x' }], parent: {}, signal: new AbortController().signal });
  assert.equal(String(child.id), 'c1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.name, 'spawn');
});

test('subagentsOf：0.2.1 只有 startActivation 也认，并归一成 id/result/dispose', async () => {
  const specs: Record<string, any>[] = [];
  const raw = {
    list: () => ['spawn'],
    async startActivation(spec: Record<string, any>) {
      specs.push(spec);
      return { childId: 'child-1', result: Promise.resolve({ structured: { ok: true } }), dispose: async () => undefined };
    },
  };
  const seam = subagentsOf(ctxOf(raw));
  assert.ok(seam, '0.2.1 形状必须被认出来（否则整台宿主被判成没有 subagents）');
  assert.equal(seam.platform, raw);

  const signal = new AbortController().signal;
  const parent = { id: 'parent' };
  const child = await seam.start('spawn', {
    label: '方向 A',
    prompt: [{ type: 'text', text: 'x' }],
    parent,
    signal,
    outputSchema: { type: 'object' },
    agentOptions: { model: 'm' },
  });
  assert.equal(String(child.id), 'child-1', '0.2.1 的 childId 要映射成旧接缝的 id');
  assert.deepEqual(await child.result, { structured: { ok: true } });
  await child.dispose();

  assert.equal(specs[0]?.provider, 'spawn');
  assert.equal(specs[0]?.label, '方向 A');
  assert.equal(specs[0]?.delivery, 'caller', '插件要的是回给调用方的结果，不该再通知父会话');
  assert.equal(specs[0]?.signal, signal);
  assert.equal(specs[0]?.request?.parent, parent);
  assert.equal(specs[0]?.request?.signal, undefined, '0.2.1 的 signal 在顶层，request 里没有它');
  assert.deepEqual(specs[0]?.request?.outputSchema, { type: 'object' });
  assert.deepEqual(specs[0]?.request?.agentOptions, { model: 'm' });
});

test('subagentsOf：0.2.2 删除 list() 改用 getProvider() 且 startActivation 拍平顶层也必须认出来', async () => {
  const { parallelism, pickProvider } = await import('../src/pro-tester/dispatch/provider.js');
  const specs: Record<string, any>[] = [];
  const providers = new Map<string, { name: string }>([
    ['spawn', { name: 'spawn' }],
    ['fork', { name: 'fork' }],
    ['custom-runner', { name: 'custom-runner' }],
  ]);
  const raw = {
    providers,
    getProvider: (name: string) => providers.get(name),
    drainDescendants: async () => undefined,
    async startActivation(spec: Record<string, any>) {
      specs.push(spec);
      return { childId: 'child-022', name: 'agent-1', result: Promise.resolve({ structured: { ok: true } }), dispose: async () => undefined };
    },
  };
  const seam = subagentsOf(ctxOf(raw));
  assert.ok(seam, '0.2.2（无 list、有 getProvider + startActivation）不能被误判成"宿主没有 subagents 服务"');
  assert.deepEqual(seam.list(), ['spawn', 'fork', 'custom-runner']);
  assert.deepEqual(parallelism(seam), { available: true, providers: ['spawn', 'fork', 'custom-runner'] });
  assert.deepEqual(pickProvider(seam), { provider: 'spawn' });
  assert.deepEqual(pickProvider(seam, 'custom-runner'), { provider: 'custom-runner' });

  const signal = new AbortController().signal;
  const parent = { id: 'parent-022' };
  const child = await seam.start('spawn', {
    label: '方向 B',
    prompt: [{ type: 'text', text: 'probe' }],
    parent,
    signal,
    outputSchema: { type: 'object' },
    agentOptions: { model: 'm' },
  });
  assert.equal(String(child.id), 'child-022');
  assert.deepEqual(await child.result, { structured: { ok: true } });
  await child.dispose();

  assert.equal(specs[0]?.provider, 'spawn');
  assert.equal(specs[0]?.label, '方向 B');
  assert.equal(specs[0]?.delivery, 'caller');
  assert.equal(specs[0]?.signal, signal);
  assert.equal(specs[0]?.request, undefined, '0.2.2 把 request 拍平到顶层，不许再包一层 request');
  assert.equal(specs[0]?.parent, parent);
  assert.deepEqual(specs[0]?.prompt, [{ type: 'text', text: 'probe' }]);
  assert.deepEqual(specs[0]?.outputSchema, { type: 'object' });
  assert.deepEqual(specs[0]?.agentOptions, { model: 'm' });

  // 即使没有内部 providers Map，仅靠公开的 getProvider 也能发现 spawn/fork 与显式请求的自定义提供方
  const opaque = subagentsOf(ctxOf({
    getProvider: (name: string) => (name === 'spawn' || name === 'acp-custom' ? { name } : undefined),
    startActivation: async () => ({ childId: 'c', result: Promise.resolve({}), dispose: async () => undefined }),
  }));
  assert.ok(opaque);
  assert.deepEqual(opaque.list(), ['spawn']);
  assert.deepEqual(pickProvider(opaque, 'acp-custom'), { provider: 'acp-custom' });
  assert.ok(pickProvider(opaque, 'missing').unavailable);
});

test('subagentsOf：缺 list/getProvider 或缺 start/startActivation 时如实返回 undefined（不假装能并行）', () => {
  assert.equal(subagentsOf(ctxOf({ start: async () => ({}) })), undefined);
  assert.equal(subagentsOf(ctxOf({ list: () => ['spawn'] })), undefined);
  assert.equal(subagentsOf(ctxOf({ getProvider: () => ({ name: 'spawn' }) })), undefined);
  assert.equal(subagentsOf(ctxOf(undefined)), undefined);
});

test('subagentsOf：0.2.1 的 activation 返回不完整时大声失败，不返回半截句柄', async () => {
  const seam = subagentsOf(ctxOf({ list: () => ['spawn'], startActivation: async () => ({ childId: 'x' }) }));
  assert.ok(seam);
  await assert.rejects(
    seam.start('spawn', { prompt: [{ type: 'text', text: 'x' }], parent: {}, signal: new AbortController().signal }),
    /startActivation 的返回值不符合契约/,
  );
});

test('subagentsOf：有 ctx.on 时为子代理挂载 watchActivity，仅监听自身 session/event、捕获 turn/end 错误且可退订', async () => {
  const listeners = new Set<(session: { id?: unknown }, event?: unknown) => void>();
  const ctx = {
    get: (name: string) =>
      name === 'subagents'
        ? {
            getProvider: (p: string) => (p === 'spawn' ? { name: p } : undefined),
            startActivation: async () => ({ childId: 'child-watch-1', result: Promise.resolve({}), dispose: async () => undefined }),
          }
        : undefined,
    on: (event: string, fn: (session: { id?: unknown }, event?: unknown) => void) => {
      assert.equal(event, 'session/event');
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  } as never;
  const seam = subagentsOf(ctx)!;
  const child = await seam.start('spawn', { prompt: [], parent: {}, signal: new AbortController().signal });
  assert.equal(typeof child.watchActivity, 'function');
  let hits = 0;
  const errors: { message: string; code?: string }[] = [];
  const stop = child.watchActivity!(() => { hits += 1; }, (err) => { errors.push(err); });
  for (const fn of listeners) fn({ id: 'other-session' }, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'ignore', code: 'X' } } } });
  assert.equal(hits, 0, '其他会话事件不能误计入当前探针活动');
  assert.equal(errors.length, 0);
  for (const fn of listeners) {
    fn({ id: 'child-watch-1' }, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: '已匹配座席当前离线或停用', code: 'MESH_SEAT_OFFLINE' } } } });
  }
  assert.equal(hits, 1);
  assert.deepEqual(errors, [{ message: '已匹配座席当前离线或停用', code: 'MESH_SEAT_OFFLINE' }]);
  stop();
  assert.equal(listeners.size, 0, '退订后必须释放监听器');
});
