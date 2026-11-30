// @purpose 端到端场景 sc_verify：一条发现从 tester_finding 记录 → 跑用例升级 → 派复核写回清单 → tester_resolve 归宿与移除/恢复闭环
// @scenario sc_verify
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/verify-lifecycle.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../../../test/helpers/scratch.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../../../src/pro-tester/tools/index.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { runFindingCase } from '../../../src/pro-tester/dispatch/run-case.js';
import { caseIo } from '../../../src/pro-tester/host/case-io.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';
import { scratchPath } from '../../../test/helpers/scratch.js';
import { execCtx } from '../../../test/helpers/exec-ctx.js';
import { checkPayload, fakeParent, fakeSubagents } from '../../../test/helpers/subagents.js';
import { testWebRecipe } from '../../../test/helpers/web-recipe.js';
import { resolveCheckRequest, runCaseRequest } from '../../../src/pro-tester/domain/panel-endpoints.js';
import { fixedChecks, fixTargets, verifyTargets } from '../../../src/pro-tester/domain/checklist.js';

test('sc_verify：记录发现 → 跑用例抓住现象升 verified → 复核确认 fixed → 移除与恢复清单', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-verify-'));
  writeFileSync(join(repo, 'package.json'), '{"name":"verify-demo","type":"module"}\n');
  const store = new RunStore(scratchPath(`e2e-verify-${Date.now()}.json`));
  const fake = fakeSubagents((req) => {
    const m = /(f_[a-f0-9]+)/.exec(req.prompt);
    return { structured: checkPayload(m?.[1] ?? 'f_1', 'fixed') };
  });
  const tools = new Map(
    goodTesterTools({
      storeFor: () => store,
      subagents: () => fake.seam,
      webRecipe: testWebRecipe,
      reportFile: reportFileIo,
      runCase: (s, rid, fid) => runFindingCase(s, rid, fid, { io: caseIo, log: () => undefined }),
      log: () => undefined,
      logWarn: () => undefined,
    }).map((t) => [t.name, t]),
  );
  const runTool = async (name: string, args: unknown) => JSON.parse(String(await tools.get(name)!.execute(args, execCtx())));

  await runTool('tester_run', { title: '复核闭环', repo, paths: ['.'] });
  const recorded = (await runTool('tester_finding', {
    title: '边界值算反',
    kind: 'bug',
    severity: 'major',
    area: 'calc',
    cause: 'calc.ts:1 返回值符号取反',
    case: { code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('抓住符号取反', () => { assert.equal(-1, 1); });\n" },
  })) as { id: string; evidenceLevel: string };
  assert.equal(recorded.evidenceLevel, 'static');

  const panelDepsObj = {
    storeFor: () => store,
    subagents: fake.seam,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    runCase: (s: RunStore, rid: string, fid: string) => runFindingCase(s, rid, fid, { io: caseIo, log: () => undefined }),
    log: () => undefined,
    logWarn: () => undefined,
    cwd: repo,
  };

  // 跑用例：断言失败 → caught → 等级升 verified
  const ran = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest(undefined, recorded.id), panelDepsObj as never);
  assert.equal(ran.ok, true, ran.error?.message ?? '');
  assert.equal((ran.value as { outcome: string }).outcome, 'caught');
  assert.equal(store.current()!.findings[0]!.evidenceLevel, 'verified');

  // 派复核：写回 fixed
  const verified = await handlePanelEndpoint('pro-tester/verify', { ids: [recorded.id] }, panelDepsObj as never);
  assert.equal(verified.ok, true);
  for (let i = 0; i < 60; i++) {
    if (store.current()!.checklist?.results?.[recorded.id]?.status === 'fixed') break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(store.current()!.checklist?.results?.[recorded.id]?.status, 'fixed');

  // 移除与恢复只动清单，不动 findings
  const dismissed = await handlePanelEndpoint('pro-tester/dismiss', { ids: [recorded.id] }, panelDepsObj as never);
  assert.equal(dismissed.ok, true);
  assert.equal(store.current()!.findings.length, 1);
  assert.deepEqual(store.current()!.checklist?.dismissed, [recorded.id]);
  await handlePanelEndpoint('pro-tester/dismiss', { ids: [recorded.id], undo: true }, panelDepsObj as never);
  assert.deepEqual(store.current()!.checklist?.dismissed, []);
});

test('sc_verify：tester_resolve 写回 wontfix/manual 归宿后可被状态工具与详情端点准确读取', async () => {
  const store = new RunStore(scratchPath(`e2e-resolve-${Date.now()}.json`));
  const tools = new Map(
    goodTesterTools({
      storeFor: () => store,
      subagents: () => undefined,
      webRecipe: testWebRecipe,
      reportFile: reportFileIo,
      log: () => undefined,
    }).map((t) => [t.name, t]),
  );
  const runTool = async (name: string, args: unknown) => JSON.parse(String(await tools.get(name)!.execute(args, execCtx())));
  await runTool('tester_run', { title: '归宿读回' });
  const f1 = (await runTool('tester_finding', { title: '保留设计', kind: 'risk', severity: 'minor', area: 'a', cause: 'a.ts:1', command: 'pwd', output: '/tmp' })) as { id: string };
  const f2 = (await runTool('tester_finding', { title: '待拍板', kind: 'architecture', severity: 'major', area: 'b', cause: 'b.ts:2', command: 'pwd', output: '/tmp' })) as { id: string };
  await runTool('tester_resolve', {
    outcomes: [
      { id: f1.id, status: 'wontfix', note: '按设计保留' },
      { id: f2.id, status: 'manual', note: '请确认 b.ts:2 边界' },
    ],
  });
  const status = (await runTool('tester_status', {})) as { checklist: { wontfix: number; manual: number; open: number } };
  assert.equal(status.checklist.wontfix, 1);
  assert.equal(status.checklist.manual, 1);
  assert.equal(status.checklist.open, 0);

  // 面板人工裁决闭环：需人工确认 -> 确认要修（重新进入修复与校验队列）-> 已解决 -> 重新打开
  const deps = {
    storeFor: () => store,
    subagents: undefined,
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    log: () => undefined,
  };
  assert.equal(fixTargets(store.current()!).length, 0, 'manual/wontfix 均不在修复队列');
  const toFix = await handlePanelEndpoint('pro-tester/resolve', resolveCheckRequest(undefined, f2.id, 'unfixed', '人工确认要修：补齐边界校验'), deps as never);
  assert.equal(toFix.ok, true, toFix.error?.message ?? '');
  assert.equal(fixTargets(store.current()!).map((item) => item.finding.id).join(','), f2.id);
  assert.equal(verifyTargets(store.current()!).map((item) => item.finding.id).join(','), f2.id);
  const report = await handlePanelEndpoint('pro-tester/report', {}, deps as never);
  assert.match((report.value as { report: string }).report, /人工确认要修：补齐边界校验/);

  const toFixed = await handlePanelEndpoint('pro-tester/resolve', resolveCheckRequest(undefined, f2.id, 'fixed'), deps as never);
  assert.equal(toFixed.ok, true);
  assert.equal(fixedChecks(store.current()!).map((item) => item.finding.id).join(','), f2.id);

  const reopened = await handlePanelEndpoint('pro-tester/resolve', resolveCheckRequest(undefined, f1.id, 'open'), deps as never);
  assert.equal(reopened.ok, true);
  assert.equal(store.current()!.checklist?.results?.[f1.id], undefined);
});

test('sc_verify：复核任务运行中可由 pro-tester/stop 及时取消', async () => {
  const store = new RunStore(scratchPath(`e2e-verify-stop-${Date.now()}.json`));
  const fake = fakeSubagents(() => ({ structured: checkPayload('f_1', 'unfixed') }));
  const deps = {
    storeFor: () => store,
    subagents: fake.seam,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    stopSession: async () => ({ children: 1, errors: [] }),
    log: () => undefined,
    logWarn: () => undefined,
  };
  await handlePanelEndpoint('pro-tester/new', { title: '停止测试', paths: ['.'] }, deps as never);
  const stopped = await handlePanelEndpoint('pro-tester/stop', {}, deps as never);
  assert.equal(stopped.ok, true);
});
