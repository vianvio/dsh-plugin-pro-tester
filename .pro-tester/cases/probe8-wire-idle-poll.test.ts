/**
 * 容器缺席时接线层在**空转**：`paint()` 算出来的段只能交给容器（`watch-wire.tsx:78` `if (!api) return;`），
 * 可 5 秒一次的轮询照跑不误（`:124`），而兜底芯片自己还有一条一模一样的轮询（`watch-item.tsx:65`）——
 * 同一个端点被问两遍，其中一遍的结果谁也用不上。
 *
 * 期望的正确行为：容器不在就**不取数**（没有消费者）；容器上线时**补一次**取数并把段注册上
 * （这样晚到的容器也不会错过那一段）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

const watching = { state: 'watching', since: 1, nudges: 0, pending: 2, total: 3, items: [], note: '' };
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('容器缺席：不空转；容器上线：补一次取数并注册段', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let api: any;
  let ready: (() => void) | undefined;
  const registered: any[] = [];
  let calls = 0;

  wireWatch({
    ctx: {
      get: () => api,
      inject: (_names: string[], cb: any) => { ready = () => cb({ inputStatusBar: bar, effect: () => undefined }); },
      effect: (fn: any) => { fn(); return undefined; },
    } as never,
    call: async () => { calls += 1; return watching; },
    registerFallback: () => () => undefined,
  });
  const bar = {
    register: (item: any) => { registered.push(item); return () => undefined; },
    update: () => true,
  };

  await flush();
  t.mock.timers.tick(15000);
  await flush();
  assert.equal(calls, 0, '段只能注册到容器上：容器不在时这次取数没有任何人能用（兜底芯片自己会问）');

  api = bar;
  ready?.();
  await flush();
  assert.deepEqual(registered.map((item) => item.label), ['修复中'], '容器上线时补一次取数，段要立刻出现');
});
