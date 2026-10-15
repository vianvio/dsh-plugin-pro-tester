/**
 * 同一次同步接线里把同一个服务查了两遍：`watch-wire.tsx:103` 与 `:106` 各调一次
 * `statusBarApiOf(input.ctx)`，中间只夹着一次 `registerFallback()`（它只做 `slots.inject` + `slots.register`，
 * 不可能让 `inputStatusBar` 在这两次之间上线）——两次拿到的答案必然相同。
 *
 * 期望：一次接线只查一次（`const existing = statusBarApiOf(ctx); if (!existing) disposeFallback = …`）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

test('接线只查一次容器服务（同一个同步块里查两遍，答案不可能不同）', () => {
  let gets = 0;
  wireWatch({
    ctx: {
      get: () => { gets += 1; return undefined; },
      inject: () => undefined,
      effect: () => undefined,
    } as never,
    call: async () => null,
    registerFallback: () => () => undefined,
  });
  assert.equal(gets, 1, `容器服务被查了 ${gets} 次`);
});
