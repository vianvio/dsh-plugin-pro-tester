/**
 * 断言**正确行为**：假宿主的 `webServer.register` 要如实返回「移除路由」的 disposer
 * ——真 `dsh-host-webserver` 的 register 就是这么定的（`@returns the disposer removing the route`）。
 * 现在跑会红：假宿主 `return route`，于是「注册了没释放」在任何 e2e 里都观察不到。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeHost } from '../test/helpers/built-host.ts';

test('假宿主的 register 必须返回 disposer（否则卸载泄漏测不出来）', () => {
  const host = fakeHost();
  const disposer = (host.ctx.webServer as { register: (r: unknown) => unknown }).register({ path: '/x', handler: () => undefined });
  assert.equal(typeof disposer, 'function', 'register 要返回 disposer：返回 route 本身等于没有释放面');
  (disposer as () => void)();
  assert.equal(host.routes.includes('/x'), false, '调过 disposer 之后路由必须没了');
});
