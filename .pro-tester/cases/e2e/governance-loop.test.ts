// @purpose 端到端场景 sc_gov：统一入口发起套件治理（mode=governance）→ 候选场景确认/淘汰 → 磁盘盘点单一真相 → 实测覆盖率与达标判词闭环
// @scenario sc_gov
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/governance-loop.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../../../test/helpers/scratch.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { goodTesterTools } from '../../../src/pro-tester/tools/index.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../../test/helpers/scratch.js';
import { fakeParent, fakeSubagents, findingsPayload } from '../../../test/helpers/subagents.js';
import { testWebRecipe } from '../../../test/helpers/web-recipe.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';
import { GOVERNANCE_STRATEGIES } from '../../../src/pro-tester/domain/strategy.js';
import { governanceVerdicts } from '../../../src/pro-tester/domain/governance-verdicts.js';
import type { GovernanceSnapshot } from '../../../src/pro-tester/domain/governance.js';

test('sc_gov：统一入口 mode=governance 自动派发 3 个治理方向并采集 .pro-tester/cases/ 客观事实', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-gov-'));
  mkdirSync(join(repo, '.pro-tester', 'cases', 'e2e'), { recursive: true });
  writeFileSync(join(repo, '.pro-tester', 'cases', 'e2e', 'login.test.mjs'), "// @purpose 登录链路\n// @scenario sc_login\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => { assert.ok(1); });\n");
  const store = new RunStore(scratchPath(`e2e-gov-${Date.now()}.json`));
  const fake = fakeSubagents(() => ({ structured: findingsPayload('治理探针') }));
  const deps = {
    storeFor: () => store,
    subagents: fake.seam,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    cwd: repo,
    log: () => undefined,
    logWarn: () => undefined,
  };

  const created = await handlePanelEndpoint('pro-tester/new', { mode: 'governance', cwd: repo }, deps as never);
  assert.equal(created.ok, true, created.error?.message ?? '');
  for (let i = 0; i < 60; i++) {
    if (store.current()!.tasks.length === GOVERNANCE_STRATEGIES.length && store.current()!.tasks.every((t) => t.state === 'ok')) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(store.current()!.tasks.map((t) => t.strategy).sort(), [...GOVERNANCE_STRATEGIES].sort());
  assert.ok(store.current()!.evidence.some((e) => e.source.startsWith('facts:suite-')));
});

test('sc_gov：tester_coverage 提候选 → 面板确认/拒绝（同步删盘）→ 写入真跑覆盖率达标', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-gov-cov-'));
  const store = new RunStore(scratchPath(`e2e-gov-cov-${Date.now()}.json`));
  const tools = new Map(
    goodTesterTools({
      storeFor: () => store,
      subagents: () => undefined,
      webRecipe: testWebRecipe,
      reportFile: reportFileIo,
      log: () => undefined,
      logWarn: () => undefined,
    }).map((t) => [t.name, t]),
  );
  const exec = { agent: { session: { id: 's-gov', header: { cwd: repo } } } };
  const covTool = tools.get('tester_coverage')!;

  // 1) 提交两条候选场景 + 落盘用例
  const first = JSON.parse(String(await covTool.execute({
    scenarios: [
      { id: 'sc_keep', name: '保留链路', steps: ['第一步', '验收'], status: 'proposed' },
      { id: 'sc_drop', name: '淘汰链路', steps: ['淘汰'], status: 'proposed' },
    ],
    cases: [
      { id: 'c_keep', kind: 'e2e', purpose: '覆盖保留链路', scenarioId: 'sc_keep', code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('keep', () => { assert.ok(1); });\n" },
      { id: 'c_drop', kind: 'e2e', purpose: '覆盖淘汰链路', scenarioId: 'sc_drop', code: "import test from 'node:test';\ntest('drop', () => {});\n" },
    ],
  }, exec))) as { suite: { files: number } };
  assert.equal(first.suite.files, 2);

  // 2) 面板逐条拍板：确认 sc_keep，拒绝 sc_drop（同步删盘 c_drop）
  const pDeps = { storeFor: () => store, cwd: repo, log: () => undefined, logWarn: () => undefined };
  const confirmed = await handlePanelEndpoint('pro-tester/scenario', { id: 'sc_keep', status: 'confirmed', cwd: repo }, pDeps as never);
  assert.equal(confirmed.ok, true);
  const rejected = await handlePanelEndpoint('pro-tester/scenario', { id: 'sc_drop', status: 'rejected', cwd: repo }, pDeps as never);
  assert.equal(rejected.ok, true);
  assert.equal(existsSync(join(repo, '.pro-tester', 'cases', 'e2e', 'c_drop.test.mjs')), false);

  // 3) 写入带真跑命令的覆盖率并核验三条判词全达标
  await covTool.execute({ e2e: 74, total: 89, command: 'node --test --experimental-test-coverage', output: 'all files 89%' }, exec);
  const snapReply = await handlePanelEndpoint('pro-tester/governance', { cwd: repo }, pDeps as never);
  assert.equal(snapReply.ok, true);
  const snap = snapReply.value as GovernanceSnapshot;
  const verdicts = governanceVerdicts(snap, snap.suite?.cases);
  assert.equal(verdicts.scenario.ok, true);
  assert.equal(verdicts.e2e.ok, true);
  assert.equal(verdicts.total.ok, true);
});

test('sc_gov：越界用例 target 在工具与持久化两层均被拦截', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-gov-sec-'));
  const store = new RunStore(scratchPath(`e2e-gov-sec-${Date.now()}.json`));
  const covTool = goodTesterTools({
    storeFor: () => store,
    subagents: () => undefined,
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    log: () => undefined,
  }).find((t) => t.name === 'tester_coverage')!;
  await assert.rejects(
    () => covTool.execute({ cases: [{ kind: 'unit', purpose: '逃逸', target: '../pwn.test.mjs', code: 'assert.ok(1)' }] }, { agent: { session: { id: 's', header: { cwd: repo } } } }),
    /越界/,
  );
});
