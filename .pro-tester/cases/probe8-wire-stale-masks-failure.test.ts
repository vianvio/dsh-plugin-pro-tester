/**
 * 拿到过摘要之后，轮询失败就**彻底无声**了：`paint()` 走的是 `segmentOf(last, broken, seenFix)`，
 * 而 `broken` 那一支的前提是 `!summary`（`watch-segment.ts:56`）——`last` 只要还在，读失败就被它挡住。
 *
 * 现场：用户点了「开始修复」，状态条显示 `修复中 剩 2/3`；宿主半在修复过程中重启（端点不认了）。
 * 之后每一次轮询都在抛错、`broken` 每一轮都被写上，屏幕上却一直是那句**冻结的** `剩 2/3`——
 * 8041e155 要治的正是"读不到不能伪装成一切正常"，这里只是换了个方向伪装：拿旧数据顶替。
 *
 * 同一形状在兜底芯片里也有：`watch-item.tsx:71` `if (broken && !summary && seenFix)`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [], note: '' };
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('拿到过摘要之后读失败：不许拿冻结的「修复中」顶替（要把读不到说出来）', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const registered: any[] = [];
  const updates: any[] = [];
  let failing = false;
  wireWatch({
    ctx: {
      get: () => ({
        register: (item: any) => { registered.push(item); return () => undefined; },
        update: (id: string, patch: any) => { updates.push({ id, ...patch }); return true; },
      }),
      effect: (fn: any) => { fn(); return undefined; },
    } as never,
    call: async () => { if (failing) throw new Error('宿主半没有上线（Unknown endpoint）'); return watching; },
    registerFallback: () => () => undefined,
  });
  await flush();
  assert.equal(registered.at(-1)?.label, '修复中');

  failing = true; // 宿主半重启，之后的每一次轮询都失败
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(updates.at(-1)?.label, '修复进度读不到', '读失败要压过手里的旧摘要（不许静默）');
  assert.equal(updates.at(-1)?.tone, 'fail');
});
