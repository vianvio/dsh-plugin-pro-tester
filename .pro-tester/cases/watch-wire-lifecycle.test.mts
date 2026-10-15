/**
 * 接线的三条行为（今天没有任何用例碰过 `watch-wire.tsx`）：
 * 容器不在 → 挂兜底；容器来了 → 撤兜底、有修复才注册段；摘要清空 → 撤下段。
 *
 * 计时器用替身接管（真 5 秒等不起），手动 tick 触发轮询。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

test('容器来了撤兜底、摘要清空撤段', async () => {
  const ticks: (() => void)[] = [];
  const realSetInterval = globalThis.setInterval;
  (globalThis as { setInterval: unknown }).setInterval = (fn: () => void) => {
    ticks.push(fn);
    return 1;
  };
  try {
    const seen: string[] = [];
    let injected: ((scope: unknown) => void) | undefined;
    const api = {
      register(item: { id: string; label: string }) {
        seen.push(`register:${item.id}:${item.label}`);
        return () => seen.push('unregister');
      },
      update(id: string) {
        seen.push(`update:${id}`);
        return true;
      },
    };
    let summary: unknown = null;
    let broken = false;
    const calls: string[] = [];
    let fallbackDisposed = false;
    wireWatch({
      ctx: {
        get: () => undefined,
        inject: (_names: string[], callback: (scope: unknown) => void) => {
          injected = callback;
        },
        effect: (fn: () => unknown) => {
          fn();
        },
      },
      call: async (endpoint: string) => {
        calls.push(endpoint);
        if (broken) throw new Error('宿主半没有上线（Unknown endpoint）');
        return summary;
      },
      registerFallback: () => {
        seen.push('fallback');
        return () => {
          fallbackDisposed = true;
        };
      },
    });
    const flush = async (): Promise<void> => {
      await Promise.resolve();
      await Promise.resolve();
    };

    assert.deepEqual(seen, ['fallback'], '容器不在：先挂兜底芯片');
    await flush();
    assert.equal(calls.length, 1, '第一轮立刻读一次');

    injected!({ inputStatusBar: api, effect: () => undefined });
    assert.equal(fallbackDisposed, true, '容器来了要撤掉兜底（同一位置不能有两份）');
    assert.deepEqual(seen.filter((one) => one.startsWith('register')), [], '还没读到修复：不注册段');

    summary = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [] };
    ticks[0]!();
    await flush();
    assert.deepEqual(seen.filter((one) => one.startsWith('register')), ['register:pro-tester-fix:修复中']);

    broken = true;
    ticks[0]!();
    await flush();
    assert.ok(seen.includes('update:pro-tester-fix'), '见过修复之后读失败：如实显示（走 update）');

    summary = null;
    broken = false;
    ticks[0]!();
    await flush();
    assert.ok(seen.includes('unregister'), '没有修复了：段要撤下（容器在没有段时整条不渲染）');
  } finally {
    (globalThis as { setInterval: unknown }).setInterval = realSetInterval;
  }
});
