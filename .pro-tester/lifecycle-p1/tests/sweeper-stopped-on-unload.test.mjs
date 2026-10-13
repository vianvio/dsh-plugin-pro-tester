import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

/** 断言**正确行为**：卸载时那个模块级复核扫帚（`dispatch/verify-jobs.ts:55-65` 的 `setInterval`）
 *  必须被停掉——`unref` 只解决「进程能不能退出」，不解决「它停没停」。现在跑会红：模块里只有
 *  `ensureSweeper()`，没有停止入口，也没人 `clearInterval`；卸载之后它每 60 秒照醒一次。 */
function run(env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '.pro-tester/lifecycle-p1/sweeper.ts'], {
      env: { ...process.env, MESH_PRO_TESTER_HOME: '/tmp/p1-probe-home', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}

test('卸载时要把模块级扫帚停掉', async () => {
  const out = await run();
  const line = /卸载后: created=\d+ cleared=\d+/.exec(out)?.[0] ?? '(没看到这一行)';
  assert.match(out, /扫帚已被停掉/, `卸载后必须有 clearInterval，现在是「${line}」`);
});

test('变异检验：补上停止入口并在卸载时调用，同一条断言必须转绿', async () => {
  const out = await run({ PROBE_MODE: 'stopped', PROBE_JOBS: './.pro-tester/lifecycle-p1/mutants/verify-jobs-stopped.ts' });
  assert.match(out, /卸载后: created=1 cleared=1/, '这条断言要能看见「有人停它」：看不见说明用例是空的');
});
