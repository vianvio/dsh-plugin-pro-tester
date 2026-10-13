/**
 * 复核 f_90257fd7：不给 command 时，默认命令里的落点（target）含空格应照样跑得起来。
 * 断言的是**正确行为**：跑失败 = 现象被抓住（命令把路径拆成多个参数、exit 1）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PASSING, caseDeps, makeRepo, storeWithCase } from '../test/helpers/case-fixture.js';
import { runFindingCase } from '../src/pro-tester/dispatch/run-case.js';

test('target 含空格：默认命令必须给落点加引号，并且真能跑起来', async () => {
  const repo = makeRepo();
  // 原发现里的 target：`my tests/计划 test.mjs`（目录名与文件名都含空格）。
  const store = storeWithCase({ code: PASSING, target: 'my tests/计划 test.mjs' }, repo);
  const result = await runFindingCase(store, store.current()!.id, store.current()!.findings[0]!.id, caseDeps([]));

  assert.equal(existsSync(join(repo, 'my tests', '计划 test.mjs')), true, '用例代码要真的落到那个含空格的路径');
  assert.equal(
    result.command,
    'node --test "my tests/计划 test.mjs"',
    `默认命令没给落点加引号：command=${JSON.stringify(result.command)} output=${JSON.stringify(result.output)}`,
  );
  assert.equal(result.exitCode, 0, `含空格的落点应该跑得起来：output=${JSON.stringify(result.output)}`);
  assert.equal(result.reproduced, false, '用例本身是通过的，不该被记成"抓住现象"');
});

test('归档进证据附录的那条命令，照着重跑仍然通过（含空格的落点）', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: PASSING, target: 'my tests/计划 test.mjs' }, repo);
  await runFindingCase(store, store.current()!.id, store.current()!.findings[0]!.id, caseDeps([]));

  const archived = store.current()!.evidence[0]!.command;
  assert.match(archived, /my tests\/计划 test\.mjs"/, `归档命令没给落点加引号：${archived}`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^NODE_TEST/.test(key)));
  const again = execFileSync('bash', ['-lc', `${archived} 2>&1`], { cwd: repo, encoding: 'utf8', env });
  assert.match(again, /pass 1/, `照着重跑应该通过：${again}`);
});
