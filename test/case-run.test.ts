/**
 * 「发现的用例」= **用一段真能跑的测试用例证明现象确实存在**（真反馈："不要只是描述，用真实的用例
 * 证明问题确实存在"）。
 *
 * 这一组钉住整条链：发现带上用例代码 → 落盘到被测仓库 → 真 `node --test` 跑一遍 → 输出归档成证据 →
 * 结论回填到发现上（面板据此显示"抓住现象 / 通过"）。跑的是**真的命令**（临时仓库里真写文件、真跑），
 * 不是断言"我们调用了一个函数"。
 *
 * 「用例」住在 `dispatch/run-case.ts`（真发现 f_29ae1256：不该长在装配层）；真正的 IO 由宿主注入，
 * 这里用宿主的那个适配器（`host/case-io.ts`）——测试跑的就是生产那条路。
 * 纯规则（什么算能跑、跑过没有）钉在 `case-domain.test.ts`；公用材料在 `helpers/case-fixture.ts`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAILING, PASSING, TS_PASSING, caseDeps, linkTsx, makeRepo, storeWithCase, type LogLine } from './helpers/case-fixture.js';
import { runFindingCase } from '../src/pro-tester/dispatch/run-case.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';

test('跑用例：代码真落盘、真跑、输出按证据归档；**失败 = 现象被抓住，等级升到已验证**', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: FAILING }, repo);
  const runId = store.current()!.id;
  const findingId = store.current()!.findings[0]!.id;
  const logs: LogLine[] = [];

  const result = await runFindingCase(store, runId, findingId, caseDeps(logs));
  assert.equal(result.ok, true, result.reason ?? '');
  assert.notEqual(result.exitCode, 0, '断言的是正确行为：它失败就是现象还在');
  assert.equal(result.reproduced, true, '回话要说清"现象被抓住了"');
  const expectedTarget = `.pro-tester/tmp/${runId}/${findingId}.test.mjs`;
  const expectedCmd = `node --test --test-timeout=30000 '${expectedTarget}'`;
  assert.equal(result.command, expectedCmd, '没给命令就用按扩展名分流的默认（.mjs → node --test --test-timeout=30000）');
  assert.equal(readFileSync(join(repo, expectedTarget), 'utf8'), FAILING, '没给 target 就落到 .pro-tester/tmp/<runId>/<发现 id>.test.mjs');
  assert.match(result.output ?? '', /故意失败/, '失败输出要留着（照着它能排查）');

  const run = store.current()!;
  assert.equal(run.evidence.length, 1, '输出归档成证据');
  assert.match(run.evidence[0]!.command, /^cd '.*' && node --test --test-timeout=30000 '\.pro-tester\/tmp\/.*\.test\.mjs'$/, '证据里留着真跑的命令（POSIX 单引号，防路径空格与注入）');
  assert.equal(run.evidence[0]!.source, `case:${findingId}`, '来源指回这条发现');
  assert.equal(run.evidence[0]!.exitCode, result.exitCode);

  const finding = run.findings[0]!;
  assert.equal(finding.case?.run?.exitCode, result.exitCode, '结论写在**这条发现自己身上**');
  assert.equal(finding.case?.run?.evidenceId, run.evidence[0]!.id, '面板/报告顺着它指到证据');
  assert.equal(finding.evidenceIds.includes(run.evidence[0]!.id), true, '跑出来的输出也挂在这条发现上（展开就能看见）');
  assert.equal(finding.evidenceLevel, 'verified', '跑失败 = 有可复现的证据 → 升级成已验证');
  assert.equal(result.evidenceLevel, 'verified');
  // 判词进事件："抓住现象"与它的解释都来自 domain/case.ts 那一份（这里不许自己拼一套说法）。
  assert.ok(run.events.some((event) => /发现「切换后没有附交接块」的用例跑了一次：抓住现象（exit \d+）—— 断言失败：现象被这条用例抓住了/.test(event.message)));
  assert.equal(run.events.at(-1)!.data?.evidenceLevel, 'verified');

  // 真跑过就必须留痕：开始（runId/finding/command/cwd）+ 结束（exitCode/耗时/reproduced）。
  const start = logs.find((line) => line.message === '跑用例：开始');
  assert.equal(start?.data?.runId, runId);
  assert.equal(start?.data?.finding, findingId);
  assert.equal(start?.data?.command, expectedCmd);
  assert.equal(start?.data?.cwd, repo);
  const finish = logs.find((line) => line.message === '跑用例：结束');
  assert.equal(finish?.data?.exitCode, result.exitCode);
  assert.equal(finish?.data?.reproduced, true);
  assert.equal(typeof finish?.data?.ms, 'number');
});

test('用例通过 ≠ 已验证：等级不升级，回话里说清"这条路径这次是好的"', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: PASSING }, repo);
  const findingId = store.current()!.findings[0]!.id;
  const result = await runFindingCase(store, store.current()!.id, findingId, caseDeps([]));

  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.exitCode, 0, result.output ?? '');
  assert.equal(result.reproduced, false);
  const finding = store.current()!.findings[0]!;
  assert.equal(finding.case?.run?.exitCode, 0);
  assert.equal(finding.evidenceLevel, 'static', '通过说明这条路径没问题——那不是"这条 bug 被验证了"');
  assert.match(store.current()!.events.at(-1)!.message, /通过（exit 0）—— 通过：这条路径当前没问题/);
});

test('默认规则只有一份：.mjs 走 node --test、.ts 走 node --import tsx --test（两条都真跑）', async () => {
  const repo = makeRepo();
  linkTsx(repo);
  const logs: LogLine[] = [];

  const mjs = storeWithCase({ code: PASSING }, repo);
  const mjsRunId = mjs.current()!.id;
  const mjsId = mjs.current()!.findings[0]!.id;
  const first = await runFindingCase(mjs, mjsRunId, mjsId, caseDeps(logs));
  const mjsExpected = `node --test --test-timeout=30000 '.pro-tester/tmp/${mjsRunId}/${mjsId}.test.mjs'`;
  assert.equal(first.command, mjsExpected, '.mjs/.js → node --test --test-timeout=30000');
  assert.equal(first.exitCode, 0, first.output ?? '');

  const ts = storeWithCase({ code: TS_PASSING, target: '.pro-tester/tmp/计划.test.ts' }, repo);
  const tsId = ts.current()!.findings[0]!.id;
  const second = await runFindingCase(ts, ts.current()!.id, tsId, caseDeps(logs));
  const tsExpected = "node --import tsx --test --test-timeout=30000 '.pro-tester/tmp/计划.test.ts'";
  assert.equal(second.command, tsExpected, '.ts/.tsx → node --import tsx --test --test-timeout=30000');
  assert.equal(second.exitCode, 0, second.output ?? '');
  assert.ok(existsSync(join(repo, '.pro-tester', 'tmp', '计划.test.ts')), '显式 .pro-tester/ 内 target 就落到那个路径');

  const starts = logs.filter((line) => line.message === '跑用例：开始');
  assert.deepEqual(starts.map((line) => line.data?.command), [mjsExpected, tsExpected]);
});

test('用例边界安全：拒绝越出 .pro-tester/ 的路径、路径穿越、绝对路径与符号链接逃逸', async () => {
  const { symlinkSync } = await import('node:fs');
  const repo = makeRepo();
  const outside = mkdtempSync(join(tmpdir(), 'case-outside-'));
  mkdirSync(join(repo, '.pro-tester'), { recursive: true });
  symlinkSync(outside, join(repo, '.pro-tester', 'escape'));

  for (const badTarget of ['test/outside.test.ts', '../outside.test.mjs', '/tmp/abs.test.mjs', '.pro-tester/escape/pwn.test.mjs']) {
    const store = storeWithCase({ code: PASSING, target: badTarget }, repo);
    const findingId = store.current()!.findings[0]!.id;
    const res = await runFindingCase(store, store.current()!.id, findingId, caseDeps([]));
    assert.equal(res.ok, false, `非法 target ${badTarget} 必须被拒绝`);
    assert.match(res.reason ?? '', /越界|禁止|逃逸/);
  }
});

test('超时是一个有名字的结局：exit 124、timedOut 落进日志与证据', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: 'echo slow', command: 'sleep 5' }, repo);
  const findingId = store.current()!.findings[0]!.id;
  const logs: LogLine[] = [];

  // 生产是 120s；这里用短时限真跑一次超时路径（同一个 `io.run` 的 timeout 语义）。
  const result = await runFindingCase(store, store.current()!.id, findingId, caseDeps(logs, 300));
  assert.equal(result.ok, true);
  assert.equal(result.timedOut, true, '超时要被具名，而不是一个没有名字的失败');
  assert.equal(result.exitCode, 124, 'execFile 的 SIGTERM 映射成 124（timeout(1) 的约定）');
  assert.match(result.output ?? '', /秒超时/);

  const finish = logs.find((line) => line.message === '跑用例：结束');
  assert.equal(finish?.data?.timedOut, true);
  assert.equal(finish?.data?.exitCode, 124);
  assert.equal(finish?.data?.finding, findingId);

  const run = store.current()!;
  assert.equal(run.evidence[0]!.exitCode, 124);
  assert.match(run.evidence[0]!.output, /秒超时/, '证据里写明是超时，而不是一个没有原因的 exit 124');
  assert.match(run.events.at(-1)!.message, /超时/);
  assert.equal(run.findings[0]!.case?.run?.exitCode, 124);
});

test('没有用例的发现：不跑、不伪造"跑过了"；拒绝也留一行日志', async () => {
  const repo = makeRepo();
  const store = storeWithCase(undefined, repo); // 这条发现只有一句话
  const findingId = store.current()!.findings[0]!.id;
  const logs: LogLine[] = [];

  const result = await runFindingCase(store, store.current()!.id, findingId, caseDeps(logs));
  assert.equal(result.ok, false);
  assert.match(result.reason ?? '', /没有可执行的用例/);
  assert.equal(store.current()!.evidence.length, 0, '没跑就没有证据');
  assert.equal(store.current()!.findings[0]!.case, undefined);
  assert.ok(logs.some((line) => line.message.startsWith('跑用例：拒绝') && line.data?.finding === findingId), '被拒也要留痕');

  // 发现不存在：同样留一行（带 runId / finding）。
  const missing = await runFindingCase(store, store.current()!.id, 'f_missing', caseDeps(logs));
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, '找不到这条发现：f_missing');
  assert.ok(logs.some((line) => line.message.startsWith('跑用例：拒绝') && line.data?.finding === 'f_missing' && line.data?.runId === store.current()!.id));
});

test('用例里的命令可以显式给（不一定是 node --test）；跑了才知道成不成', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: 'echo hi', command: 'cat package.json > /dev/null && echo 自定义命令通过' }, repo);
  const result = await runFindingCase(store, store.current()!.id, store.current()!.findings[0]!.id, caseDeps([]));
  assert.equal(result.exitCode, 0, result.output ?? '');
  assert.match(result.command ?? '', /自定义命令通过/);
  assert.match(result.output ?? '', /自定义命令通过/);
});

test('归档的复现命令带引号：仓库路径含空格时照着重跑还能跑（真发现 #29）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'case-space-'));
  const repo = join(root, 'My Project');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{"name":"fixture","private":true}\n');
  const store = storeWithCase({ code: PASSING }, repo);

  const result = await runFindingCase(store, store.current()!.id, store.current()!.findings[0]!.id, caseDeps([]));
  assert.equal(result.exitCode, 0, result.output ?? '');
  const archived = store.current()!.evidence[0]!.command;
  assert.match(archived, /cd '.*My Project' && node --test --test-timeout=30000/, '归档命令里的路径必须被 POSIX 单引号包住');

  // 把归档的那条命令原样交给 bash：必须还能跑通（这就是"可复现"的意思）。
  const { execFileSync } = await import('node:child_process');
  // 剥掉 node:test 自己的环境变量再复跑（生产里 `host/case-io.ts` 也是这么做的）：
  // 否则 node 会以"递归跑测试"为由跳过，看到的就不是这条命令的真实结局。
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^NODE_TEST/.test(key)));
  const again = execFileSync('bash', ['-lc', `${archived} 2>&1`], { cwd: root, encoding: 'utf8', env });
  assert.match(again, /pass 1/, '照着重跑：同一条命令仍然通过');
});

test('跑用例途中「这一次测试」被换掉：如实说没落上，绝不回"跑完了"（真发现：曾经回 ok + 空 evidenceId）', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: PASSING }, repo);
  const findingId = store.current()!.findings[0]!.id;
  const runId = store.current()!.id;
  // 用例正在跑的那段时间里，有人重开了一次测试：store 里那份 run 被整个换掉（真发生过的时序）。
  const original = store.mutate.bind(store);
  store.mutate = (async (change: Parameters<typeof original>[0]) => {
    store.set(createRun('另开的一次测试', { paths: [] }));
    return await original(change);
  }) as typeof store.mutate;

  const logs: LogLine[] = [];
  const result = await runFindingCase(store, runId, findingId, caseDeps(logs));
  assert.equal(result.ok, false, '结论没落上就不能说"跑完了"');
  assert.match(result.reason ?? '', /重开或清空|没能记上/);
  assert.equal(result.evidenceId, undefined, '一条证据都没写进去，就不许回一个 evidenceId');
  assert.ok(logs.some((entry) => entry.message === '跑用例：跑完了，但 run 已经不在了（结论没落上）'), '日志要留下一行');
});
