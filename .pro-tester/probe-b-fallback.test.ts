import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { wireWatch } from '../src/pro-tester/panel/watch-wire.js';

/** 把**真的**状态条容器加载进来（profile 里装的那份产物），用它自己的 createStatusBar。 */
const req = createRequire(import.meta.url.replace(/\.ts$/, '.cjs'));
let container: any;
globalThis.window = { __ModuleLoader__: { load: (spec: any) => { container = spec.factory(req); } } } as never;
await import('/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js');

const SUMMARY = { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [{ id: 'f_a', title: 'A' }] };

test('容器卸载（热重载/被禁用）之后，兜底芯片要回来——"容器不在就用我们自己的芯片"是这条线的设计口径', async () => {
  let fallbackRegistrations = 0;
  let fallbackDisposals = 0;
  let fireInject: ((scope: any) => void) | undefined;
  let scopeCleanup: (() => void) | undefined;
  let stopPoll: (() => void) | undefined;

  wireWatch({
    ctx: {
      get: () => undefined, // apply 那一刻容器还没上线
      inject: (_names: string[], cb: (scope: any) => void) => { fireInject = cb; },
      effect: (fn: () => unknown) => { stopPoll = fn() as () => void; },
    } as never,
    call: async () => SUMMARY as never,
    registerFallback: () => { fallbackRegistrations += 1; return () => { fallbackDisposals += 1; }; },
  });
  assert.equal(fallbackRegistrations, 1, '一开始没有容器：先上兜底芯片');

  // 容器上线（cordis 的 inject 回调）
  fireInject!({ inputStatusBar: container.createStatusBar(), effect: (fn: () => unknown) => { scopeCleanup = fn() as () => void; } });
  assert.equal(fallbackDisposals, 1, '容器上线：撤掉兜底（任何时刻只有一个东西在显示）');

  // 容器消失（插件卸载 / 热重载）：scope.effect 的注销函数被调用
  scopeCleanup!();

  console.log('FALLBACK_REGISTRATIONS=', fallbackRegistrations, 'DISPOSALS=', fallbackDisposals);
  stopPoll?.();
  assert.equal(fallbackRegistrations, 2, '容器走了：兜底芯片要重新上线，否则这一段进度在界面上彻底消失');
});
