/**
 * 复核探针（f_58cc1d0d）：用例跑完时这次测试已被换掉，回执必须如实说"没落上"。
 *
 * 我独立写这条，不依赖修复方那份回归测试：真落盘 + 真子进程（用例自己睡 1.2 秒），
 * 中途把 store 换成另一份 run——这正是面板上"点跑用例，同时另一处点新建/清空"的真形态。
 * 断言的是**正确行为**：跑失败 = 现象被抓住（还回 ok:true + 空证据）；跑通过 = 现象不在了。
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
import { runCaseRequest } from '../src/pro-tester/domain/panel-endpoints.js';
import { scratchPath } from '../test/helpers/scratch.js';

/** 真跑 1.2 秒、真失败（exit 1）的用例：跑动窗口足够长，中途换 run 一定撞得上。 */
const SLOW_FAILING_CASE = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "test('慢用例：1.2 秒后故意失败', async () => {",
  '  await new Promise((resolve) => setTimeout(resolve, 1200));',
  '  assert.equal(1, 1 + 1);',
  '});',
  '',
].join('\n');

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'probe-midflight-repo-'));
  writeFileSync(join(repo, 'package.json'), '{"name":"probe","private":true}\n');
  return repo;
}

function storeWithCase(repo: string, file: string): RunStore {
  const store = new RunStore(scratchPath(file));
  const run = EMPTY_RUN('run_old', '换掉前那份', buildScope({ cwd: repo, repo, claim: 'c' }));
  recordFinding(run, {
    title: '探针：跑用例途中被换掉',
    kind: 'bug',
    severity: 'major',
    area: 'probe',
    cause: 'probe',
    source: 'host',
    case: { code: SLOW_FAILING_CASE },
  });
  store.set(run);
  return store;
}

test('跑用例途中 run 被换掉：不许回 ok:true + 空 evidenceId', async () => {
  const repo = makeRepo();
  const store = storeWithCase(repo, 'probe-midflight-swap.json');
  const findingId = store.current()!.findings[0]!.id;

  // 真形态：用例跑动 1.2 秒，第 400ms 处用户点了「新建」——当前那份 run 的 id 变了。
  let swapped = false;
  const swapAt = new Promise<void>((resolve) => {
    setTimeout(() => {
      store.set(EMPTY_RUN('run_new', '换掉后那份', buildScope({ cwd: repo, repo })));
      swapped = true;
      resolve();
    }, 400);
  });

  const result = await runFindingCase(store, 'run_old', findingId, { io: caseIo, timeoutMs: 30_000 });
  await swapAt;

  assert.equal(swapped, true, '前提：真的换过 run（否则验的不是这条路径）');
  assert.equal(result.outcome, 'caught', `前提：用例真跑完了（exit ${result.exitCode} / ${result.outcome}）`);
  const current = store.current()!;
  assert.equal(result.ok, false, `回了 ok:true 却什么都没归档（evidenceId=${JSON.stringify(result.evidenceId)}，新 run 里证据 ${current.evidence.length} 条）`);
  assert.match(result.reason ?? '', /重开|清空|换/, `拒收理由要说清为什么没记上：${result.reason}`);
  assert.equal(current.id, 'run_new', '新那份 run 没被这次回填碰到');
  assert.equal(current.evidence.length, 0, '新那份 run 里一条证据都不该有');
});

test('照旧跑（没人动过 run）：结论要真落进当前那份 run（对照组，防"永远回 false"）', async () => {
  const repo = makeRepo();
  const store = storeWithCase(repo, 'probe-midflight-control.json');
  const findingId = store.current()!.findings[0]!.id;

  const result = await runFindingCase(store, 'run_old', findingId, { io: caseIo, timeoutMs: 30_000 });

  assert.equal(result.outcome, 'caught', `前提：用例真跑完且真失败（exit ${result.exitCode}）`);
  assert.equal(result.ok, true, `没人换 run 时这条路径必须成功：${result.reason ?? ''}`);
  assert.ok(result.evidenceId, '成功时必须带一个真证据 id');
  const current = store.current()!;
  assert.equal(current.evidence.length, 1, '证据要落进当前那份 run');
  assert.equal(current.evidence[0]!.id, result.evidenceId);
  assert.equal(current.findings[0]!.case?.run?.evidenceId, result.evidenceId, '发现上要能指回这次跑的证据');
});

test('面板端点这条通道也一样：换掉后不许回成功（面板不能写"归档了"）', async () => {
  const repo = makeRepo();
  const store = storeWithCase(repo, 'probe-midflight-endpoint.json');
  const findingId = store.current()!.findings[0]!.id;

  const swapAt = new Promise<void>((resolve) => {
    setTimeout(() => {
      store.set(EMPTY_RUN('run_new', '换掉后那份', buildScope({ cwd: repo, repo })));
      resolve();
    }, 400);
  });
  const deps = {
    storeFor: () => store,
    subagents: undefined,
    log: () => undefined,
    runCase: (s: RunStore, runId: string, id: string) => runFindingCase(s, runId, id, { io: caseIo, timeoutMs: 30_000 }),
  };
  const reply = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s_probe', findingId), deps as never);
  await swapAt;

  assert.equal(reply.ok, false, `端点回了 ok:true（value=${JSON.stringify(reply.value)}）——面板会照着说"输出已归档成证据"`);
  assert.match(reply.error?.message ?? '', /重开|清空|换/);
  assert.equal(store.current()!.evidence.length, 0);
});

test('跑用例途中「清空」：也不许回成功（现象的另一半）', async () => {
  const repo = makeRepo();
  const store = storeWithCase(repo, 'probe-midflight-clear.json');
  const findingId = store.current()!.findings[0]!.id;

  const clearAt = new Promise<void>((resolve) => {
    setTimeout(() => {
      void store.clear().then(resolve);
    }, 400);
  });
  const deps = {
    storeFor: () => store,
    subagents: undefined,
    log: () => undefined,
    runCase: (s: RunStore, runId: string, id: string) => runFindingCase(s, runId, id, { io: caseIo, timeoutMs: 30_000 }),
  };
  const reply = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s_probe', findingId), deps as never);
  await clearAt;

  // 只断言"不许谎报成功"：清空后这份 run 已经不在了，怎么拒是端点层的事。
  assert.equal(reply.ok, false, `清空之后端点回了 ok:true（value=${JSON.stringify(reply.value)}）`);
  assert.equal(store.current(), null, '清空之后没有 run 可写（拒收不等于把清掉的那份退回来）');
});
