// @purpose 端到端场景 sc_gov：统一入口发起套件治理（mode=governance）→ 候选场景确认/淘汰 → 磁盘盘点单一真相 → 实测覆盖率与达标判词闭环
// @scenario sc_gov
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/governance-loop.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../../../test/helpers/scratch.js';
import { scanManagedSuite } from '../../../src/pro-tester/analysis/suite-scan.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { goodTesterTools } from '../../../src/pro-tester/tools/index.js';
import { execCtx } from '../../../test/helpers/exec-ctx.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../../test/helpers/scratch.js';
import { fakeParent, fakeSubagents, findingsPayload } from '../../../test/helpers/subagents.js';
import { testWebRecipe } from '../../../test/helpers/web-recipe.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';
import { GOVERNANCE_STRATEGIES } from '../../../src/pro-tester/domain/strategy.js';
import { governanceVerdicts } from '../../../src/pro-tester/domain/governance-verdicts.js';
import { governanceSummary, normalizeGovernance, scenarioStats, type GovernanceSnapshot } from '../../../src/pro-tester/domain/governance.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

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
  const exec = execCtx({ sessionId: 's-gov', cwd: repo });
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
    () => covTool.execute({ cases: [{ kind: 'unit', purpose: '逃逸', target: '../pwn.test.mjs', code: 'assert.ok(1)' }] }, execCtx({ sessionId: 's', cwd: repo })),
    /越界/,
  );
});

test('sc_gov：共享多场景 e2e 不重复计数、缺/无效 @scenario 分列、拒绝单条不误删共享模块', async (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-gov-multi-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const e2eDir = join(repo, '.pro-tester', 'cases', 'e2e');
  mkdirSync(e2eDir, { recursive: true });
  const sharedPath = join(e2eDir, 'shared.test.mjs');
  const sharedRel = '.pro-tester/cases/e2e/shared.test.mjs';
  const missingPath = join(e2eDir, 'missing.test.mjs');
  const invalidPath = join(e2eDir, 'invalid.test.mjs');
  writeFileSync(
    sharedPath,
    '// @purpose 共享模块\n// @scenario sc_a\n// @scenario sc_b\n// @scenario sc_a\nimport test from \'node:test\';\nimport assert from \'node:assert/strict\';\ntest(\'shared\', () => { assert.equal(1, 1); });\n',
  );
  writeFileSync(
    missingPath,
    '// @purpose 缺失场景头\nimport test from \'node:test\';\nimport assert from \'node:assert/strict\';\ntest(\'missing\', () => { assert.ok(true); });\n',
  );
  writeFileSync(
    invalidPath,
    '// @purpose 无效场景头\n// @scenario sc_a sc_b\n// @scenario sc_ghost\nimport test from \'node:test\';\nimport assert from \'node:assert/strict\';\ntest(\'invalid\', () => { assert.ok(true); });\n',
  );

  const store = new RunStore(scratchPath(`e2e-gov-multi-${Date.now()}.json`));
  const covTool = goodTesterTools({
    storeFor: () => store,
    subagents: () => undefined,
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    log: () => undefined,
    logWarn: () => undefined,
  }).find((tool) => tool.name === 'tester_coverage')!;
  const exec = execCtx({ sessionId: 's-multi', cwd: repo });

  // 1) 多场景绑定只计 1 个文件，同时覆盖 sc_a 与 sc_b；缺/无效 @scenario 单独统计且不混淆 missingHeaders
  const seeded = JSON.parse(String(await covTool.execute({
    scenarios: [
      { id: 'sc_a', name: '场景 A', steps: ['A'], status: 'confirmed' },
      { id: 'sc_b', name: '场景 B', steps: ['B'], status: 'confirmed' },
      { id: 'sc_c', name: '场景 C', steps: ['C'], status: 'confirmed' },
      { id: 'sc_d', name: '场景 D', steps: ['D'], status: 'confirmed' },
    ],
    cases: [
      { id: 'c_stale', kind: 'e2e', purpose: '旧单条登记', target: sharedRel, scenarioId: 'sc_a', code: '', status: 'kept' },
      {
        id: 'c_pair',
        kind: 'e2e',
        purpose: '同时淘汰的共享内联模块',
        scenarioIds: ['sc_c', 'sc_d'],
        code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('pair', () => { assert.ok(1); });\n",
      },
    ],
  }, exec))) as {
    scenario: { covered: number };
    suite: { files: number; e2e: number; missingHeaders: number; missingScenarios: number; invalidScenarios: number };
    summary: { cases: number; runnableCases: number };
  };
  assert.equal(seeded.suite.files, 4);
  assert.equal(seeded.suite.e2e, 4);
  assert.equal(seeded.summary.cases, 4);
  assert.equal(seeded.summary.runnableCases, 4);
  assert.equal(seeded.suite.missingHeaders, 0);
  assert.equal(seeded.suite.missingScenarios, 1);
  assert.equal(seeded.suite.invalidScenarios, 1);
  assert.equal(seeded.scenario.covered, 4);

  const scanBefore = scanManagedSuite(repo);
  const sharedInfo = scanBefore.cases.find((c) => c.path === sharedRel)!;
  assert.equal(sharedInfo.scenarioId, 'sc_a');
  assert.deepEqual(sharedInfo.scenarioIds, ['sc_a', 'sc_b']);
  const invalidInfo = scanBefore.cases.find((c) => c.path.endsWith('/invalid.test.mjs'))!;
  assert.deepEqual(invalidInfo.invalidScenarios?.sort(), ['sc_a sc_b', 'sc_ghost']);

  // 2) 面板拒绝 sc_a：共享文件不得删除，仅移除 // @scenario sc_a，sc_b 仍保持已覆盖且旧单条台账同步改绑 sc_b
  const pDeps = { storeFor: () => store, cwd: repo, log: () => undefined, logWarn: () => undefined };
  const rejectA = await handlePanelEndpoint('pro-tester/scenario', { id: 'sc_a', status: 'rejected', cwd: repo }, pDeps as never);
  assert.equal(rejectA.ok, true);
  assert.equal(existsSync(sharedPath), true, '拒绝共享模块中一条场景时不得误删文件');
  assert.deepEqual((rejectA.value as { retainedCases?: string[] }).retainedCases, [sharedRel]);
  assert.equal((rejectA.value as { prunedCases?: string[] }).prunedCases, undefined);
  assert.doesNotMatch(readFileSync(sharedPath, 'utf8'), /@scenario\s+sc_a\b/);
  assert.match(readFileSync(sharedPath, 'utf8'), /@scenario\s+sc_b\b/);
  const afterA = rejectA.value as GovernanceSnapshot;
  assert.equal(scenarioStats(afterA, afterA.suite?.cases).covered, 3, 'sc_b、sc_c、sc_d 仍应被覆盖');
  assert.equal(afterA.cases.find((c) => c.id === 'c_stale')?.status, 'kept');
  assert.equal(afterA.cases.find((c) => c.id === 'c_stale')?.scenarioId, 'sc_b');

  // 3) 同一工具调用同时拒绝 c_pair 的 sc_c 和 sc_d，以及 shared.test.mjs 仅剩的 sc_b：均应干净删除且不误报 retained
  const rejectRest = JSON.parse(String(await covTool.execute({
    scenarios: [
      { id: 'sc_b', status: 'rejected' },
      { id: 'sc_c', status: 'rejected' },
      { id: 'sc_d', status: 'rejected' },
    ],
  }, exec))) as { prunedCases?: string[]; retainedCases?: string[] };
  assert.equal(existsSync(sharedPath), false, '最后一个绑定场景也被拒绝后应删除文件');
  assert.equal(existsSync(join(e2eDir, 'c_pair.test.mjs')), false, '同次拒绝全部绑定场景后应删除共享文件');
  assert.ok(rejectRest.prunedCases?.includes(sharedRel));
  assert.ok(rejectRest.prunedCases?.includes('.pro-tester/cases/e2e/c_pair.test.mjs'));
  assert.equal(rejectRest.retainedCases, undefined);
});

test('sc_gov：当前仓库正式 e2e 套件均具合法 @scenario 绑定且覆盖全部已确认场景', () => {
  const scan = scanManagedSuite(REPO_ROOT);
  const baseline = normalizeGovernance(
    JSON.parse(readFileSync(join(REPO_ROOT, '.pro-tester', 'governance.json'), 'utf8')),
    REPO_ROOT,
  );
  const e2e = scan.cases.filter((c) => c.kind === 'e2e');
  assert.ok(e2e.length > 0);
  assert.equal(scan.missingScenarios, 0, `存在缺 @scenario 的 e2e：${e2e.filter((c) => c.missingScenario).map((c) => c.path).join('、')}`);
  assert.equal(scan.invalidScenarios, 0, `存在无效 @scenario 的文件：${scan.cases.filter((c) => c.invalidScenarios?.length).map((c) => `${c.path}(${c.invalidScenarios!.join(',')})`).join('、')}`);
  const stats = scenarioStats(baseline, scan.cases);
  assert.deepEqual(stats.gaps.map((s) => s.id), [], '所有已确认场景都应有正式 e2e 绑定');
  // 存量宿主只读首条指令，其余旧场景仍有独立的工程回归。升级后的扫描器应能从文件本身读到全部绑定。
  const firstOnly = new Set(e2e.map(file => file.scenarioId));
  for (const id of ['sc_mx0ik7p1_1', 'sc_mx0ik7p1_2', 'sc_mx0ik7p1_3', 'sc_mx0ik7p1_4']) {
    assert.ok(firstOnly.has(id), `旧版扫描器无法识别 ${id}`);
  }
  const bound = new Set(e2e.flatMap(file => file.scenarioIds ?? []));
  for (const id of ['sc_install', 'sc_probe', 'sc_verify']) assert.ok(bound.has(id), `合并后缺少原绑定 ${id}`);
  assert.equal(governanceSummary(baseline, scan.cases).cases, scan.cases.length);
});
