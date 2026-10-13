import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';

/** 断言**正确行为**：在飞的用例（`host/case-io.ts:70` 起的 detached 进程组 + `:81` 那个**没有 unref**
 *  的超时计时器）不许把宿主吊住——跑完全部 disposer 之后进程要能**自己**退出。
 *  现在跑会红：`activeResources` 里还剩 ProcessWrap + 两个 PipeWrap + Timeout；被 SIGTERM 收掉之后
 *  用例的子进程组还会变成 ppid=1 的孤儿继续占着被测仓库。 */
function start(env = {}) {
  return spawn(process.execPath, ['--import', 'tsx', '.pro-tester/lifecycle-p1/case-inflight.ts'], {
    env: { ...process.env, MESH_PRO_TESTER_HOME: '/tmp/p1-probe-home', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function exitsByItself(env) {
  const child = start(env);
  const code = await Promise.race([
    new Promise((resolve) => child.on('exit', (c) => resolve(c))),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 10_000)),
  ]);
  if (code === 'timeout') child.kill('SIGKILL');
  // 收尾：用例的子进程组是 detached 的，杀 fixture 不会连带它，所以用例的命令里带了 marker。
  spawnSync('pkill', ['-f', 'p1-case-marker']);
  return code;
}

test('在飞的用例：跑完全部 disposer 之后进程要能自己退出', async () => {
  const code = await exitsByItself({});
  assert.notEqual(code, 'timeout', '事件循环里还有活句柄（在飞用例的子进程 + 它的计时器）：宿主 shutdown 之后退不出，用例的子进程组还会变成孤儿');
});

test('对照：用例跑完了就该能自己退出（证明上面那条测的是在飞的那次用例）', async () => {
  const code = await exitsByItself({ PROBE_CMD: 'true' });
  assert.notEqual(code, 'timeout', '用例跑完之后不该还有句柄留着');
});
