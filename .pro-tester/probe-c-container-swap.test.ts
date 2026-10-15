import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { wireWatch } from '../src/pro-tester/panel/watch-wire.js';

const req = createRequire(import.meta.url.replace(/\.ts$/, '.cjs'));
let container: any;
globalThis.window = { __ModuleLoader__: { load: (spec: any) => { container = spec.factory(req); } } } as never;
await import('/Users/vian/.dsh/profiles/desktop/node_modules/dsh-plugin-status-bar/client.js');

const SUMMARY = { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [{ id: 'f_a', title: 'A' }] };

test('容器换了一个实例（重新 apply / 热重载）之后，段要注册到新容器上：update 回 false = 它不在里面', async () => {
  const bar1 = container.createStatusBar();
  let stopPoll: (() => void) | undefined;
  const wire = wireWatch({
    ctx: { get: () => bar1, inject: () => {}, effect: (fn: () => unknown) => { stopPoll = fn() as () => void; } } as never,
    call: async () => SUMMARY as never,
    registerFallback: () => () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  console.log('BAR1=', JSON.stringify(bar1.list().map((i: any) => i.id)));

  const bar2 = container.createStatusBar(); // 容器重新 apply：新的 bar 实例，里面没有我们的段
  wire.attachToContainer(bar2);            // 服务重新 provide 时 inject 回调走的就是这条路
  console.log('BAR2=', JSON.stringify(bar2.list().map((i: any) => i.id)), 'UPDATE_UNKNOWN_RETURN=', bar2.update('pro-tester-fix', {}));
  stopPoll?.();
  assert.equal(bar1.list().length, 1, '第一个容器里注册过段');
  assert.equal(bar2.list().length, 1, '新容器里段必须补注册：update 返回 false 就是"它不在这个容器里"');
});
