/**
 * 「跑用例途中当前 run 被换掉」这条路径（真发现 f_60b3d37e / f_58cc1d0d）。
 *
 * 事故原样：用例真跑完了，可这中间用户点了「新建」（或同会话重开了一次测试），当前那份 run 的 id
 * 已经变了——旧代码照样回 `ok: true`，面板于是写"输出已归档成证据"，而磁盘上一条证据都没有。
 * 断言的是正确行为：**没落上的事不许报成功**。
 *
 * 这条测试要真跑到"换掉"那一步才算数（`ran`）：否则它只是"没跑成"，与要验的路径无关。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { buildScope } from '../src/pro-tester/domain/scope.js';
import { recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { runFindingCase } from '../src/pro-tester/dispatch/run-case.js';
import { caseIo } from '../src/pro-tester/host/case-io.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { scratchPath } from './helpers/scratch.js';

test('面板「跑用例」途中用户点了「新建」：端点必须如实拒绝，不许回 ok:true + 空证据', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'midflight-'));
  writeFileSync(join(repo, 'package.json'), '{"name":"x","private":true}\n');
  const store = new RunStore(scratchPath('midflight.json'));
  const run = EMPTY_RUN('run_old', '跑用例', buildScope({ cwd: repo, repo, claim: 'c' }));
  recordFinding(run, {
    title: '切换后没有附交接块', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host',
    case: { code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('故意失败', () => { assert.equal(1, 1 + 1); });\n" },
  });
  store.set(run);
  const findingId = run.findings[0]!.id;

  // 跑动期间用户新建了一次测试（面板「新建」/「清空」，或同会话里重开 tester_run）：当前 run 的 id 变了。
  let ran = false;
  const fakeRun = async (): Promise<{ exitCode: number; output: string; timedOut: boolean; started: boolean }> => {
    ran = true;
    store.set(EMPTY_RUN('run_new', '新的一次测试', buildScope({ cwd: repo, repo })));
    return { exitCode: 1, output: '故意失败', timedOut: false, started: true };
  };
  const io = {
    ...caseIo,
    run: fakeRun,
    runArgv: fakeRun,
  };
  const deps = {
    storeFor: () => store,
    subagents: undefined,
    log: () => undefined,
    runCase: (s: RunStore, runId: string, id: string) => runFindingCase(s, runId, id, { io, log: () => undefined }),
  };

  const reply = await handlePanelEndpoint('pro-tester/run-case', { sessionId: 's1', findingId }, deps as never);
  assert.equal(ran, true, '前提：用例真跑过（否则这条测试验的不是"跑完发现被换掉"）');
  assert.equal(reply.ok, false, 'ok:true + 空 evidenceId = 声称归档了一件不存在的事');
  assert.match(reply.error!.message, /重开|清空|换/, `拒收理由要说清为什么没记上：${reply.error!.message}`);
  assert.equal(store.current()!.id, 'run_new', '新那份 run 还在（拒收不等于把它退了）');
  assert.equal(store.current()!.evidence.length, 0, '新那份 run 一条证据都不该有');
});
