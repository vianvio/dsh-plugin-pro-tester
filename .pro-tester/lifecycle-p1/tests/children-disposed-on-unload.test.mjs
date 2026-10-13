import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

/** 断言**正确行为**：卸载插件树时，还活着的子代理（探针）必须被释放——不许留下「登记着、
 *  没人 dispose、取消信号也没中止」的句柄。现在跑会红：`host/run-control.ts:24` 的 `sessions`
 *  是模块级 Map，只有用户点「停止」才释放；`host/install.ts:73` 那条唯一的 `ctx.effect` 只管 skill。 */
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

test('卸载时要释放活着的子代理', async () => {
  const out = await run('child.ts');
  const line = /卸载后: [^\n]*/.exec(out)?.[0] ?? '(没看到这一行)';
  assert.match(out, /卸载后: liveChildren=0 disposed=1 signal\.aborted=true/, `卸载后必须把子代理放掉，现在是「${line}」`);
});
