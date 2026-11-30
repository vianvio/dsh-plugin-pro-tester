/**
 * 统一测试治理流水线专项回归测试：
 * - `.pro-tester/cases/{e2e,unit}/` 实时磁盘盘点、标准头解析与缺失检测
 * - 同模块碎片 / 标题撞车检测与 `.pro-tester/` 野生残留识别
 * - 磁盘即真相：`saveGovernance` / `pruneCases` 绝不误删直接在 `.pro-tester/cases/` 维护的文件
 * - `temp-clean` 清理 `.pro-tester/tmp/<runId>` 时完好保留 `.pro-tester/cases/` 与 `governance.json`
 * - `suiteFacts` 事实采集与日常 `test-gap` 归属提示
 * - `fixRequestText` 对治理 run 与普通探测 run 分别注入收编/合并纪律
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatCaseHeader, parseCaseHeader } from '../src/pro-tester/domain/governance-cases.js';
import { EMPTY_GOVERNANCE, isScenarioCovered, scenarioCoverRefs } from '../src/pro-tester/domain/governance.js';
import { fixRequestText } from '../src/pro-tester/domain/fix-request.js';
import { scanManagedSuite, managedCasesForSources } from '../src/pro-tester/analysis/suite-scan.js';
import { suiteFacts } from '../src/pro-tester/analysis/facts/suite.js';
import { saveGovernance } from '../src/pro-tester/persistence/governance-store.js';
import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { cleanupProbeArtifacts } from '../src/pro-tester/host/temp-clean.js';

test('标准头格式化与解析：支持 @purpose / @scenario / @command 及旧注释兼容', () => {
  const header = formatCaseHeader({ id: 'checkout', kind: 'e2e', purpose: '走通下单支付', scenarioId: 'sc_pay' });
  const parsed = parseCaseHeader(`${header}import test from 'node:test';\n`);
  assert.equal(parsed.purpose, '走通下单支付');
  assert.equal(parsed.scenarioId, 'sc_pay');
  assert.equal(parsed.command, "node --test --test-timeout=30000 '.pro-tester/cases/e2e/checkout.test.mjs'");

  const legacy = parseCaseHeader('// 由 dsh-plugin-pro-tester 治理：老格式目的\n// 跑法：node --test x.mjs\n');
  assert.equal(legacy.purpose, '老格式目的');
  assert.equal(legacy.command, 'node --test x.mjs');
});

test('实时磁盘盘点：识别 e2e/unit、缺规范头、同模块碎片、标题撞车与野生残留', () => {
  const repo = mkdtempSync(join(tmpdir(), 'suite-scan-'));
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'auth.ts'), 'export const login = () => true;\n');
  mkdirSync(join(repo, '.pro-tester', 'cases', 'e2e'), { recursive: true });
  mkdirSync(join(repo, '.pro-tester', 'cases', 'unit'), { recursive: true });
  mkdirSync(join(repo, '.pro-tester', 'probe5'), { recursive: true });
  writeFileSync(join(repo, '.pro-tester', 'probe5', 'leftover.ts'), '// stray\n');

  writeFileSync(
    join(repo, '.pro-tester', 'cases', 'e2e', 'login.test.mjs'),
    `// @purpose 登录主链路\n// @scenario sc_login\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { login } from '../../../src/auth.js';\ntest('登录成功', () => { assert.equal(login(), true); });\n`,
  );
  writeFileSync(
    join(repo, '.pro-tester', 'cases', 'unit', 'auth-a.test.mjs'),
    `// @purpose 校验 auth 模块 A\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { login } from '../../../src/auth.js';\ntest('重复标题', () => { assert.ok(login()); });\n`,
  );
  writeFileSync(
    join(repo, '.pro-tester', 'cases', 'unit', 'auth-b.test.mjs'),
    `import test from 'node:test';\nimport { login } from "../../../src/auth.js";\ntest("重复标题", () => {});\n`,
  );

  const scan = scanManagedSuite(repo);
  assert.equal(scan.cases.length, 3);
  assert.equal(scan.e2e, 1);
  assert.equal(scan.unit, 2);
  assert.equal(scan.missingHeaders, 1, 'auth-b 缺少 @purpose 头');
  assert.equal(scan.zeroAsserts, 1, 'auth-b 零断言');
  assert.deepEqual(scan.strayFiles, ['.pro-tester/probe5/'], '野生目录要被抓出来');
  assert.ok(scan.overlaps.some((g) => g.why.includes('标题完全撞车')), '单双引号的重复标题都要抓到');
  assert.ok(scan.overlaps.some((g) => g.anchor.includes('src/auth.ts')), '同一源码模块被多文件分散覆盖要报');

  // 场景覆盖单一真相：磁盘 @scenario 绑定即算覆盖
  const sc = { id: 'sc_login', name: '登录', steps: ['输入密码'], status: 'confirmed' as const, at: 1 };
  assert.equal(isScenarioCovered(sc, scan.cases), true);
  assert.deepEqual(scenarioCoverRefs(sc, scan.cases), ['.pro-tester/cases/e2e/login.test.mjs']);

  // 源码到受管用例的反向归属（供日常 test-gap 防膨胀）
  const mapped = managedCasesForSources(repo, ['src/auth.ts']);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0]!.cases.length, 3);
});

test('磁盘即真相：saveGovernance 不误删直接维护的 .pro-tester/cases/ 文件，但清理显式 dropped 文件', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'disk-truth-'));
  const unitDir = join(repo, '.pro-tester', 'cases', 'unit');
  mkdirSync(unitDir, { recursive: true });
  const directFile = join(unitDir, 'hand-crafted.test.mjs');
  const dropFile = join(unitDir, 'old-dup.test.mjs');
  writeFileSync(directFile, '// @purpose 直接维护的模块单测\n');
  writeFileSync(dropFile, '// @purpose 准备淘汰的重复用例\n');

  const state = EMPTY_GOVERNANCE(repo);
  state.cases.push({
    id: 'old_dup',
    kind: 'unit',
    purpose: '准备淘汰的重复用例',
    code: '',
    target: '.pro-tester/cases/unit/old-dup.test.mjs',
    status: 'dropped',
    at: 1,
  });

  const pruned = await saveGovernance(state);
  assert.equal(existsSync(directFile), true, '未登记进 JSON 的正式套件文件绝不能被误删');
  assert.equal(existsSync(dropFile), false, '显式 dropped 的受管文件应当被清理');
  assert.deepEqual(pruned.removed, ['.pro-tester/cases/unit/old-dup.test.mjs']);
});

test('temp-clean 清理 .pro-tester/tmp/<runId> 时完好保护 .pro-tester/cases/ 与 governance.json', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'clean-protect-'));
  const managed = join(repo, '.pro-tester', 'cases', 'unit', 'keep.test.mjs');
  const gov = join(repo, '.pro-tester', 'governance.json');
  const tmpScript = join(repo, '.pro-tester', 'tmp', 'run_99', 'scratch.test.mjs');
  mkdirSync(join(repo, '.pro-tester', 'cases', 'unit'), { recursive: true });
  mkdirSync(join(repo, '.pro-tester', 'tmp', 'run_99'), { recursive: true });
  writeFileSync(managed, '// @purpose 保留\n');
  writeFileSync(gov, '{"scenarios":[]}\n');
  writeFileSync(tmpScript, '// temp\n');

  const report = await cleanupProbeArtifacts({ runId: 'run_99', scopeRepo: repo, caseFiles: true });
  assert.equal(existsSync(tmpScript), false, 'tmp/<runId> 应当清干净');
  assert.equal(existsSync(managed), true, '受管正式套件绝不许被清理碰');
  assert.equal(existsSync(gov), true, '基线文件绝不许被清理碰');
  assert.ok(report.removed.some((p) => p.includes('tmp/run_99')));
});

test('suiteFacts 产出四份客观治理事实；fixRequestText 按模式注入收编纪律', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'suite-facts-'));
  const facts = await suiteFacts.collect({ root: repo, repoRoot: repo, files: [] });
  assert.equal(facts.length, 4);
  assert.match(facts[0]!.command, /正式套件盘点/);
  assert.match(facts[1]!.command, /核心业务场景与覆盖率基线/);
  assert.match(facts[2]!.command, /重复与碎片整合候选/);
  assert.match(facts[3]!.command, /规范头、零断言与/);

  const govRun = createRun('治理测试', { paths: [], repo, mode: 'governance' });
  recordFinding(govRun, { title: '合并碎片', kind: 'duplication', severity: 'major', area: '.pro-tester/cases', cause: 'c', source: 'host' });
  const govWorkOrder = fixRequestText(govRun);
  assert.match(govWorkOrder, /套件治理/);
  assert.match(govWorkOrder, /合并优先于新增/);

  const probeRun = createRun('日常改动', { paths: ['src'], repo, mode: 'git' });
  recordFinding(probeRun, { title: '修 bug', kind: 'bug', severity: 'major', area: 'src', cause: 'c', source: 'host' });
  const probeWorkOrder = fixRequestText(probeRun);
  assert.match(probeWorkOrder, /回归用例优先合并进/);
  assert.match(probeWorkOrder, /\.pro-tester\/cases\//);
});

test('suiteFacts 非空套件/损坏基线告警 + 磁盘唯一真相（删盘后不再虚报 100%）+ 拒绝场景同步删盘', async () => {
  const { governanceHandlers } = await import('../src/pro-tester/panel-rpc/governance-handlers.js');
  const { scenarioStats } = await import('../src/pro-tester/domain/governance.js');
  const repo = mkdtempSync(join(tmpdir(), 'suite-full-'));
  mkdirSync(join(repo, '.pro-tester', 'cases', 'e2e'), { recursive: true });
  mkdirSync(join(repo, '.pro-tester', 'tmp', 'stale-item'), { recursive: true });
  writeFileSync(join(repo, '.pro-tester', 'wild.mjs'), '// stray\n');
  // 1) 损坏 governance.json 与损坏 config.json 必须在 facts 中显式告警
  writeFileSync(join(repo, '.pro-tester', 'governance.json'), '{corrupt');
  writeFileSync(join(repo, '.pro-tester', 'config.json'), '{bad-cfg');
  const badFacts = await suiteFacts.collect({ root: repo, repoRoot: repo, files: [] });
  assert.match(badFacts[1]!.output, /governance\.json 解析失败/);
  assert.match(badFacts[1]!.output, /config\.json 解析失败/);
  assert.match(badFacts[3]!.output, /tmp 散落 1/);

  // 2) 磁盘唯一真相：state.cases 残留悬空 .pro-tester/cases/ 记录，传入空 diskCases 必须判 0 覆盖
  const staleState = {
    repo,
    scenarios: [{ id: 'sc_a', name: '场景 A', steps: ['步骤 1'], status: 'confirmed' as const, at: 1 }],
    cases: [{ id: 'c_ghost', kind: 'e2e' as const, purpose: '悬空', code: '', target: '.pro-tester/cases/e2e/ghost.test.mjs', scenarioId: 'sc_a', status: 'new' as const, at: 1 }],
    updatedAt: 1,
  };
  const statsWithDisk = scenarioStats(staleState, []);
  assert.equal(statsWithDisk.covered, 0, '磁盘已删除的受管用例不得让已确认场景虚报已覆盖');

  // 3) 面板拒绝场景时同步扫描磁盘 @scenario 并清理受管文件
  const diskE2e = join(repo, '.pro-tester', 'cases', 'e2e', 'sc-drop.test.mjs');
  writeFileSync(diskE2e, "// @purpose 场景 A 用例\n// @scenario sc_a\nimport test from 'node:test';\ntest('a', () => {});\n");
  writeFileSync(join(repo, '.pro-tester', 'config.json'), JSON.stringify({ coverageCommand: 'npm run cov' }));
  writeFileSync(join(repo, '.pro-tester', 'governance.json'), JSON.stringify({
    repo,
    scenarios: [
      { id: 'sc_a', name: '场景 A', steps: ['步骤 1'], status: 'confirmed', at: 1 },
      { id: 'sc_p', name: '待定场景', steps: ['步骤 P'], status: 'proposed', at: 1 },
    ],
    cases: [],
    coverage: { e2e: 0.72, total: 0.88, command: 'npm run cov', output: '72%/88%', at: 1 },
    updatedAt: 1,
  }));
  const richFacts = await suiteFacts.collect({ root: repo, repoRoot: repo, files: [] });
  assert.match(richFacts[1]!.output, /配置的覆盖率命令|配置的总覆盖率命令/);
  assert.match(richFacts[3]!.output, /待用户确认的候选场景/);

  const res = (await governanceHandlers['pro-tester/scenario'](
    { id: 'sc_a', status: 'rejected', cwd: repo },
    { cwd: repo, log: () => undefined, logWarn: () => undefined } as never,
  )) as { prunedCases?: string[] };
  assert.equal(existsSync(diskE2e), false, '拒绝场景必须同步删除磁盘上带匹配 @scenario 的受管文件');
  assert.ok(res.prunedCases?.includes('.pro-tester/cases/e2e/sc-drop.test.mjs'));
});
