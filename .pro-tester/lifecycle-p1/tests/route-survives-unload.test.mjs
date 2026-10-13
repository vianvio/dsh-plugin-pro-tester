import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

/** 断言**正确行为**：卸载（`fork.dispose()`，宿主卸载插件树时跑的就是它）之后那条面板路由必须被摘掉、
 *  旧闭包不许再应答。现在跑会红：`utils/rpc-channel.ts:108` 把真实现返回的 disposer 丢掉了、
 *  也没把注册放进 `ctx.effect`（真 WebServer 的契约见 `dsh-host-webserver/lib/index.js:177`）。 */
function run(fixture) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', `.pro-tester/lifecycle-p1/${fixture}`], {
      env: { ...process.env, MESH_PRO_TESTER_HOME: '/tmp/p1-probe-home' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}

test('卸载之后旧实例不许再应答面板请求', async () => {
  const out = await run('unload.ts');
  const line = /卸载后: routes=\[[^\]]*\]/.exec(out)?.[0] ?? '(没看到这一行)';
  assert.match(out, /卸载后: routes=\[\]/, `卸载后路由表必须为空，现在是「${line}」：没摘掉就是旧闭包继续应答`);
  assert.match(out, /卸载后: 路由已摘掉/, '旧闭包不许应答面板请求');
});

test('重装（热重载形状）不许落在旧实例上', async () => {
  const out = await run('unload.ts');
  assert.doesNotMatch(out, /已由其他实例注册/, '重装时不该出现「已由其他实例注册」：那说明旧路由还占着位置，面板继续打到旧闭包');
});
