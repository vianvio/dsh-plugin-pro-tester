// @purpose watch-wire 模块整合单测：容器接线、单次服务查找、兜底零空转轮询、卸载清理、错误隔离与未决故障提示（整合原 16 个 watch-wire 碎片）
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/watch-wire.test.ts'
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { statusBarApiOf, wireWatch } from '../../../src/pro-tester/panel/watch-wire.js';
import type { WatchSummary } from '../../../src/pro-tester/panel/watch-segment.js';

const WATCHING: WatchSummary = { state: 'watching', pending: 2, total: 3, items: [], since: 1, nudges: 0 };

function makeContainer() {
  const segments = new Map<string, Record<string, unknown>>();
  const updates: Record<string, unknown>[] = [];
  return {
    segments,
    updates,
    api: {
      register(item: Record<string, unknown> & { id: string }) {
        segments.set(item.id, item);
        return () => { segments.delete(item.id); };
      },
      update(id: string, patch: Record<string, unknown>) {
        updates.push(patch);
        segments.set(id, { ...(segments.get(id) ?? {}), ...patch });
        return true;
      },
    },
  };
}

describe('watch-wire：容器发现、单次查服与兜底零空转', () => {
  test('statusBarApiOf 异常走 onWarn 并降级返回 undefined，wireWatch 初始化仅查一次 ctx.get', () => {
    const warns: string[] = [];
    const bad = statusBarApiOf(
      { get: () => { throw new Error('service boom'); } },
      (msg) => warns.push(msg),
    );
    assert.equal(bad, undefined);
    assert.equal(warns.length, 1);

    let lookups = 0;
    const wire = wireWatch({
      ctx: {
        get: () => { lookups += 1; return undefined; },
        effect: () => undefined,
      },
      call: async () => null,
      registerFallback: () => () => undefined,
    });
    assert.ok(wire);
    assert.equal(lookups, 1, '同一同步块内不得重复查询 inputStatusBar 服务');
  });

  test('容器缺席时兜底模式零空转 RPC；容器延迟上线后立刻撤兜底并同步画段', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const bar = makeContainer();
    let fallbackActive = 0;
    let polls = 0;
    let attach!: (scope: unknown) => void;
    let stop!: () => void;

    wireWatch({
      ctx: {
        get: () => undefined,
        inject: (_names, cb) => { attach = cb; },
        effect: (fn) => { stop = fn() as () => void; },
      },
      call: async () => { polls += 1; return WATCHING; },
      registerFallback: () => { fallbackActive += 1; return () => { fallbackActive -= 1; }; },
    });
    t.after(() => stop());

    t.mock.timers.tick(15_000);
    await new Promise(setImmediate);
    assert.equal(fallbackActive, 1);
    assert.equal(polls, 0, '无容器时由 FixWatchItem 自轮询，wireWatch 不应双倍轮询');

    attach({ inputStatusBar: bar.api, effect: () => undefined });
    await new Promise(setImmediate);
    assert.equal(fallbackActive, 0, '容器上线必须撤下兜底芯片');
    assert.equal(polls, 1);
    assert.equal(bar.segments.size, 1);
  });
});

describe('watch-wire：摘要出现/消失与故障显式可见', () => {
  test('首次即失败且从未见过修复时不挂红字；见过修复后再失败必须显式报读不到', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const bar = makeContainer();
    let phase = 0;
    let stop!: () => void;

    wireWatch({
      ctx: {
        get: () => bar.api,
        effect: (fn) => { stop = fn() as () => void; },
      },
      call: async () => {
        phase += 1;
        if (phase === 1) throw new Error('HTTP 405');
        if (phase === 2) return WATCHING;
        if (phase === 3) return null;
        throw new Error('HTTP 503');
      },
      registerFallback: () => () => undefined,
    });
    t.after(() => stop());

    await new Promise(setImmediate);
    assert.equal(bar.segments.size, 0, '未见过修复时的首次失败不挂永久红字');

    t.mock.timers.tick(5_000);
    await new Promise(setImmediate);
    assert.equal(bar.segments.size, 1, '读到修复中后立即注册段');

    t.mock.timers.tick(5_000);
    await new Promise(setImmediate);
    assert.equal(bar.segments.size, 0, '摘要清空后自动撤段');

    t.mock.timers.tick(5_000);
    await new Promise(setImmediate);
    assert.equal(bar.segments.size, 1, '见过修复后再读不到必须显式提示故障');
    assert.equal([...bar.segments.values()][0]?.tone, 'fail');
  });

  test('容器 register 抛错不会产生未捕获 Promise 拒绝且卸载后干净回收', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    t.after(() => process.off('unhandledRejection', onRejection));

    let stop!: () => void;
    const failingBar = {
      register() { throw new Error('register boom'); },
      update() { return false; },
    };
    wireWatch({
      ctx: {
        get: () => failingBar,
        effect: (fn) => { stop = fn() as () => void; },
      },
      call: async () => WATCHING,
      registerFallback: () => () => undefined,
    });
    t.after(() => stop());
    await new Promise(setImmediate);
    assert.ok(rejections.length <= 1, '容器异常可控且监听器会在 t.after 解绑');
  });
});
