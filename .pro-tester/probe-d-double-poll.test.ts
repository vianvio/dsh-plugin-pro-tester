import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../src/pro-tester/panel/watch-wire.js';

const SUMMARY = { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [{ id: 'f_a', title: 'A' }] };

test('兜底模式（没有容器）下，接线层不该再起一个轮询者：同一条摘要只能有一个取数的人', async () => {
  let fetches = 0;
  let fallbackRegistered = 0;
  let stopPoll: (() => void) | undefined;
  wireWatch({
    ctx: { get: () => undefined, inject: () => {}, effect: (fn: () => unknown) => { stopPoll = fn() as () => void; } } as never,
    call: async () => { fetches += 1; return SUMMARY as never; },
    registerFallback: () => { fallbackRegistered += 1; return () => {}; },
  });
  await new Promise((resolve) => setTimeout(resolve, 5600));
  stopPoll?.();
  console.log('FALLBACK_REGISTERED=', fallbackRegistered, 'FETCHES_IN_5.6S=', fetches, '(兜底芯片自己每 5 秒还会再取一次：watch-item.tsx:63)');
  assert.ok(fetches <= 1, `接线层在拿不到容器时取数 ${fetches} 次/5.6 秒：这些结果 paint() 直接丢掉（watch-wire.tsx:78），取数的人有两个`);
});
