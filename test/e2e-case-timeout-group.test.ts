/**
 * 端到端：**超时终止的是"整组进程"**，不只是那个直接子进程。
 *
 * 真发现 f_375b8dab：从前那条超时只 `kill` 了 `bash`，用例自己 spawn 出来的孙进程活得好好的
 * ——它在被测仓库里继续跑（跑的是一个**故意失败**的用例，谁在跑什么完全说不清），还会继续往
 * 磁盘上写东西。用户看到的是"超时了"，机器上留下的是一条还在跑的测试。
 *
 * 这里拿**副作用**当判据（真跑，不是断言"我们调用了 kill"）：用例派生一个孙进程，2 秒后往仓库里
 * 落一个文件；超时设在 600ms。超时真的收掉整组 → 文件永远不出现；只杀直接子进程 → 文件会冒出来。
 * 顺带钉住这一档的判词与退出码（超时 = 有名字的结局，不是"失败"）。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { runFindingCase } from '../src/pro-tester/dispatch/run-case.js';
import { caseDeps, makeRepo, storeWithCase, type LogLine } from './helpers/case-fixture.js';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('超时：连同孙进程一起收掉（它没机会在被测仓库里留下副作用）', async () => {
  const repo = makeRepo();
  const marker = join(repo, 'grandchild-survived.txt');
  // 用例本体：派生一个 2 秒后才落盘的孙进程，然后自己睡死（等宿主来杀）。
  const code = [
    "import { spawn } from 'node:child_process';",
    `spawn('bash', ['-c', ${JSON.stringify(`sleep 2 && echo alive > ${JSON.stringify(marker)}`)}], { stdio: 'ignore' });`,
    'setTimeout(() => {}, 60_000);',
    '',
  ].join('\n');
  const store = storeWithCase({ code }, repo);
  const run = store.current()!;
  const logs: LogLine[] = [];

  const result = await runFindingCase(store, run.id, run.findings[0]!.id, caseDeps(logs, 600));
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.outcome, 'timeout', '宿主自己杀的 = 超时（不是"失败"，更不是"抓住现象"）');
  assert.equal(result.exitCode, 124);
  assert.equal(result.reproduced, false, '超时没有结论：不算证据');

  // 等到孙进程本来该落盘的那一刻之后再看：它没机会了。
  await wait(2_600);
  assert.equal(existsSync(marker), false, `孙进程活过了超时（它落下了 ${marker}）——超时必须对整组发信号，不能只杀直接子进程`);
  assert.equal(existsSync(join(repo, '.pro-tester', 'tmp', run.id, `${run.findings[0]!.id}.test.mjs`)), true, '用例本身留着（重跑/缩小范围再看都能用）');
  const archived = store.current()!.evidence[0]!;
  assert.equal(archived.exitCode, 124, '证据里的退出码与判词同一档');
  assert.match(archived.output, /超时/, '证据里写明这是超时被终止前的输出');
  assert.equal(store.current()!.findings[0]!.evidenceLevel, 'static', '超时不许把发现升成"已验证"');
});
