/**
 * 断言**正确行为**：e2e 用的假宿主（`test/helpers/built-host.ts`）里 `webServer.register` 必须
 * 照真实现的契约返回「摘掉这条路由」的 disposer——真 `dsh-host-webserver` 就是这么定的
 * （`lib/index.js:177`：`return () => { table.delete(route.path); }`）。
 *
 * 现在跑会红：假宿主 `return route;`。于是「注册了没释放」在任何 e2e 里都观察不到，
 * 未提交改动里改过的 `test/e2e-host-apply.test.ts`（走的就是这个假宿主）也就测不出卸载泄漏。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeHost } from '../../../test/helpers/built-host.js';

test('假宿主的 webServer.register 必须返回 disposer（否则卸载泄漏测不出来）', () => {
  const host = fakeHost();
  const disposer = host.ctx.webServer.register({ path: '/pro-tester', handler: () => undefined });
  assert.equal(typeof disposer, 'function', '返回 route 本身等于没有释放面：注册与释放不成对，测不出来');
  disposer();
  assert.equal(host.routes.includes('/pro-tester'), false, '调过 disposer 之后这条路由必须没了');
});
