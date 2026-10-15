import assert from 'node:assert/strict';
import test from 'node:test';
import { wireWatch } from '../../src/pro-tester/panel/watch-wire.js';

/** 容器替身：这里只关心「上没上/撤没撤」，段 API 的真实语义由 case-container-swap 那条用例盯。 */
const bar = { register: () => () => {}, update: () => true };
const SUMMARY = { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [{ id: 'f_a', title: 'A' }] };

test('容器卸载之后兜底芯片要回来：撤兜底只能发生在段真的注册成功之后', () => {
  let registrations = 0;
  let disposals = 0;
  let fireInject: ((scope: any) => void) | undefined;
  let containerGone: (() => void) | undefined;
  let stopPoll: (() => void) | undefined;
  wireWatch({
    ctx: {
      get: () => undefined, // apply 那一刻容器还没上线
      inject: (_names: string[], cb: (scope: any) => void) => { fireInject = cb; },
      effect: (fn: () => unknown) => { stopPoll = fn() as () => void; },
    } as never,
    call: async () => SUMMARY as never,
    registerFallback: () => { registrations += 1; return () => { disposals += 1; }; },
  });
  assert.equal(registrations, 1, '一开始没有容器：先上兜底芯片');
  fireInject!({ inputStatusBar: bar, effect: (fn: () => unknown) => { containerGone = fn() as () => void; } });
  assert.equal(disposals, 1, '容器上线：撤掉兜底');
  containerGone!(); // 容器被卸载/热重载：scope 的注销函数被调用
  stopPoll?.();
  assert.equal(registrations, 2, '容器走了要重新上兜底，否则这一段进度在界面上彻底消失（设计口径：容器不在 → 用自己的芯片兜底）');
});
