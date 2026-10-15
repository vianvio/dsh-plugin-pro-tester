/**
 * 5f250429 的回归网补在**发生地**：`watch-wire.tsx`。
 *
 * 现象的原始重现（在副本里把 `paint()` 改回 `segmentOf(...) ?? BROKEN_SEGMENT` 就能看见）：
 * 容器上线那一刻 `last` 还是 null、第一次读也没回来，一段 `修复进度读不到 / tone=fail` 就被注册上，
 * 而且**再也不会撤下**——用户根本没在修任何东西。
 *
 * 仓库自己的 `test/*.test.ts` 里没有任何一条碰 `wireWatch`（grep 命中 0）：这个 bug 能原样回归，
 * 而 488 条测试全绿（实测）。这两条就是那道网。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [], note: '' };
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function fakeBar(log: { registered: any[]; updates: any[]; unregistered: string[] }) {
  return {
    register: (item: any) => {
      log.registered.push(item);
      return () => { log.unregistered.push(item.id); };
    },
    update: (id: string, patch: any) => { log.updates.push({ id, ...patch }); return true; },
  };
}

test('还没见过修复：容器上线也不许挂那段红字（不许 `?? BROKEN_SEGMENT`）', async () => {
  const log = { registered: [] as any[], updates: [] as any[], unregistered: [] as string[] };
  wireWatch({
    ctx: { get: () => fakeBar(log), effect: () => undefined } as never, // 容器已上线，读还没回来
    call: async () => { throw new Error('宿主半没有上线（Unknown endpoint）'); },
    registerFallback: () => () => undefined,
  });
  await flush();
  assert.deepEqual(log.registered.map((item) => item.label), [], '读不到 + 没见过修复 → 一个段都不注册');
});

test('段跟着摘要出现与消失：修复结束撤下；之后读不到再如实挂回来', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const log = { registered: [] as any[], updates: [] as any[], unregistered: [] as string[] };
  let answer: any = watching;
  wireWatch({
    ctx: { get: () => fakeBar(log), effect: (fn: any) => { fn(); return undefined; } } as never,
    call: async () => { if (answer instanceof Error) throw answer; return answer; },
    registerFallback: () => () => undefined,
  });
  await flush();
  assert.equal(log.registered.at(-1)?.label, '修复中', '读到修复 → 段注册上');

  answer = null; // 修复做完、清单被清空：端点回 null
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(log.unregistered, ['pro-tester-fix'], '没有摘要就把段撤下（容器在没有段时整条不渲染）');
  assert.equal(log.registered.length, 1, '撤下之后不许再注册新段');

  answer = new Error('宿主半没有上线'); // 宿主半重启：端点不认了
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(log.registered.at(-1)?.label, '修复进度读不到', '见过修复 + 读不到 → 如实挂回来（不许静默）');
  assert.equal(log.registered.at(-1)?.tone, 'fail');
});
