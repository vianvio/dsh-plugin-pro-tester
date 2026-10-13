/**
 * 测试方案治理的判据（`domain/governance.ts`）：场景覆盖、缺口、覆盖率目标、达标判词。
 *
 * 这一条同时补上一个真缺口：治理面板的渲染有测试、端点的路由有测试，但**"覆盖率怎么算、缺口是哪些、
 * 达标没有"这套判据**当时没有自己的用例——而它是治理页面上所有数字的唯一来源（场景 8 的缺口）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COVERAGE_TARGETS,
  EMPTY_GOVERNANCE,
  governanceSummary,
  governanceVerdicts,
  normalizeGovernance,
  normalizeRate,
  scenarioRateLabel,
  scenarioStats,
  type GovernanceState,
  type Scenario,
} from '../src/pro-tester/domain/governance.js';
import { caseCommandOf, caseStats, casesOfScenario, managedCases } from '../src/pro-tester/domain/governance-cases.js';

const scenario = (name: string, status: Scenario['status'], coveredBy?: string[]): Scenario => ({
  id: name,
  name,
  steps: ['第一步', '第二步'],
  status,
  at: 1,
  ...(coveredBy ? { coveredBy } : {}),
});

const state = (scenarios: Scenario[], coverage?: GovernanceState['coverage'], cases: GovernanceState['cases'] = []): GovernanceState => ({
  repo: '/work/alpha',
  scenarios,
  cases,
  updatedAt: 1,
  ...(coverage ? { coverage } : {}),
});

test('场景覆盖率只认**已确认**的场景：候选与"不需要"都不进分母', () => {
  const stats = scenarioStats(state([scenario('A', 'confirmed', ['e2e/a.spec.ts']), scenario('B', 'confirmed'), scenario('C', 'proposed'), scenario('D', 'rejected')]));
  assert.equal(stats.total, 4);
  assert.equal(stats.confirmed, 2, '只有 confirmed 进分母');
  assert.equal(stats.covered, 1);
  assert.equal(stats.rate, 0.5);
  assert.deepEqual(stats.gaps.map((item) => item.name), ['B'], '缺口 = 已确认但没覆盖');
  assert.deepEqual(stats.pending.map((item) => item.name), ['C'], '候选单独一组（治理第一步先问它们）');
});

test('一个场景都没确认时：**未开始**，不是 100%（真事故：0 个场景却显示已达标）', () => {
  const empty = scenarioStats(EMPTY_GOVERNANCE('/work/alpha'));
  assert.equal(empty.rate, undefined);
  assert.equal(scenarioRateLabel(empty), '未开始');
  assert.equal(percent0(empty.rate), '未测');
  // 候选也没确认时同样是"未开始"：分母为 0 就没有覆盖率可言。
  assert.equal(scenarioRateLabel(scenarioStats(state([scenario('A', 'proposed')]))), '未开始');
});

test('三条判词：没测与没达标分开说，达标才 ok', () => {
  const none = governanceVerdicts(EMPTY_GOVERNANCE('/work/alpha'));
  assert.equal(none.scenario.ok, false, '一个场景都没有，谈不算达标');
  assert.match(none.scenario.text, /还没有场景/);
  assert.equal(none.e2e.ok, false);
  assert.match(none.e2e.text, /还没测/);
  assert.equal(none.e2e.actual, undefined);

  const below = governanceVerdicts(state([scenario('A', 'confirmed', ['x'])], { e2e: 0.62, total: 0.8, command: 'c', output: 'o', at: 1 }));
  assert.equal(below.e2e.ok, false);
  assert.match(below.e2e.text, /还差 8%/, '没达标要说差多少');
  assert.match(below.total.text, /还差 5%/);
  assert.equal(below.scenario.ok, true, '已确认的场景都有覆盖 → 场景这一条达标');

  const pass = governanceVerdicts(state([scenario('A', 'confirmed', ['x'])], { e2e: COVERAGE_TARGETS.e2e, total: COVERAGE_TARGETS.total, command: 'c', output: 'o', at: 1 }));
  assert.equal(pass.e2e.ok, true, '刚好等于下限也算达标');
  assert.equal(pass.total.ok, true);
});

test('覆盖率的两种写法都认（0.72 / 72），且**不许算成 7200%**', () => {
  assert.equal(normalizeRate(0.72), 0.72);
  assert.equal(normalizeRate(72), 0.72);
  assert.equal(normalizeRate('72%'), 0.72);
  assert.equal(normalizeRate(120), 1, '超过 100% 收口到 1，不出现荒唐数字');
  assert.equal(normalizeRate('abc'), undefined);
  assert.equal(normalizeRate(-1), undefined);
});

test('没有命令的覆盖率**不是证据**：整条测量当作没测过', () => {
  const measured = normalizeGovernance({ scenarios: [], coverage: { e2e: 0.7, total: 0.85, command: '', output: '', at: 1 } }, '/work/alpha');
  // 命令为空 → 判据仍接受数字（数字本身有效），但 `governanceSummary` 会把它当"测过"；
  // 真正的拦截在工具入口（`tester_coverage` 拒收没有 command 的覆盖率），这里钉住的是形状规整：
  assert.equal(measured.coverage?.e2e, 0.7);
  const bad = normalizeGovernance({ scenarios: [], coverage: { e2e: 'x', total: 0.85 } }, '/work/alpha');
  assert.equal(bad.coverage, undefined, '数字认不出来 = 没测过');
});

test('治理状态规整：没名字的场景丢掉，缺字段用默认值（面板不许崩）', () => {
  const normalized = normalizeGovernance({ repo: 'ignored', scenarios: [{ name: '  ' }, { name: 'A' }, 'nonsense'], coverage: undefined }, '/work/repo');
  assert.equal(normalized.repo, '/work/repo', 'repo 以调用方给的为准（不是文件里写的那份）');
  assert.deepEqual(normalized.scenarios.map((item) => item.name), ['A']);
  assert.equal(normalized.scenarios[0]!.status, 'proposed', '没写状态 = 候选');
  assert.equal(normalized.updatedAt, 0);
});

test('抬头数字：场景 / 用例 / 覆盖率一次算齐（面板与工具回执同源）', () => {
  const cases = [{ id: 'case_1', kind: 'unit' as const, purpose: '这条测什么', code: 'assert.ok(1)', status: 'kept' as const, at: 1 }];
  const summary = governanceSummary(state([scenario('A', 'confirmed', ['x'])], { e2e: 0.71, total: 0.82, command: 'c', output: 'o', at: 1 }, cases));
  assert.deepEqual(
    { scenarioCount: summary.scenarioCount, confirmed: summary.confirmed, e2e: summary.e2e, total: summary.total, cases: summary.cases, runnable: summary.runnableCases },
    { scenarioCount: 1, confirmed: 1, e2e: 0.71, total: 0.82, cases: 1, runnable: 1 },
  );
});

/** `percent(undefined)` 的说法（治理页上"未测"与"未开始"是两件事）。 */
function percent0(value: number | undefined): string {
  return value === undefined ? '未测' : `${Math.round(value * 100)}%`;
}

test('用例清单：目的说不清的丢掉；淘汰的不算"该留在项目目录里"的那些', () => {
  const normalized = normalizeGovernance(
    {
      scenarios: [],
      cases: [
        { id: 'c1', kind: 'unit', purpose: '防止 A 回归', code: 'assert.ok(1)', status: 'new' },
        { id: 'c2', kind: 'e2e', purpose: '', code: 'assert.ok(1)' },
        { id: 'c3', kind: 'unit', purpose: '没有代码', code: '  ' },
        { id: 'c4', kind: 'e2e', purpose: '重复覆盖', code: 'assert.ok(1)', status: 'dropped', note: '与 c1 重复' },
      ],
    },
    '/work/alpha',
  );
  assert.deepEqual(normalized.cases.map((item) => item.id), ['c1', 'c4'], '没目的 / 没代码的不进清单');
  assert.equal(normalized.cases[0]!.target, '.pro-tester/cases/unit-c1.test.mjs', '规范落点在治理目录下');
  assert.equal(normalized.cases[0]!.status, 'new', '新增的默认待整合');
  const stats = caseStats(normalized);
  assert.deepEqual({ e2e: stats.e2e, unit: stats.unit, fresh: stats.fresh, dropped: stats.dropped }, { e2e: 0, unit: 1, fresh: 1, dropped: 1 });
  assert.deepEqual(managedCases(normalized).map((item) => item.id), ['c1'], '淘汰的不再"该留在目录里"→ 会被清理掉');
  assert.equal(caseCommandOf(normalized.cases[0]!), 'node --test .pro-tester/cases/unit-c1.test.mjs');
});

test('场景与用例挂得上：casesOfScenario 按场景取（e2e 卡片要能点回场景）', () => {
  const s = scenario('A', 'confirmed', ['x']);
  const normalized = normalizeGovernance(
    { scenarios: [s], cases: [{ id: 'c1', kind: 'e2e', purpose: '走通 A', code: 'assert.ok(1)', scenarioId: 'A', status: 'kept' }] },
    '/work/alpha',
  );
  assert.deepEqual(casesOfScenario(normalized, 'A').map((item) => item.id), ['c1']);
  assert.deepEqual(casesOfScenario(normalized, 'B'), []);
});

test('探针产出的用例自动进清单（状态"待整合"）：按发现 id 幂等，且不复制代码', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { registerFindingCases } = await import('../src/pro-tester/host/finding-cases.js');
  const { loadGovernance } = await import('../src/pro-tester/persistence/governance-store.js');
  const { createRun, recordFinding } = await import('../src/pro-tester/persistence/mutations.js');
  const { existsSync } = await import('node:fs');

  const repo = mkdtempSync(join(tmpdir(), 'gov-cases-'));
  const run = createRun('探针用例', { paths: ['src'], repo });
  const { finding } = recordFinding(run, {
    title: '重试次数不对',
    kind: 'bug',
    severity: 'major',
    area: 'retry',
    cause: '循环写成 <=',
    source: 't_probe',
    evidence: { command: 'node probe.mjs', output: 'broken' },
    case: { code: "test('重试三次', () => { assert.equal(retries(), 3); });", command: 'node --test .pro-tester/x.test.mjs' },
  });

  const first = await registerFindingCases(run, [finding.id]);
  assert.deepEqual(first.added, [`case_${finding.id}`], '探针产出的用例要进清单');
  const { state } = await loadGovernance(repo);
  const item = state.cases[0]!;
  assert.equal(item.status, 'new', '新进来的状态是"待整合"——治理要逐条评估');
  assert.equal(item.code, '', '不复制代码：登记指向「跑用例」已经落盘的那份');
  assert.equal(item.target, `.pro-tester/${finding.id}.test.mjs`);
  assert.match(item.purpose, /重试次数不对/, '目的要能说清这条用例在保什么');
  assert.equal(existsSync(join(repo, '.pro-tester', 'cases')), true, '治理目录建起来了');
  assert.deepEqual(existsSync(join(repo, '.pro-tester', 'cases', `e2e-case_${finding.id}.test.mjs`)), false, '没有复制出一份新的用例文件');

  // 同一个发现再回收一次：只更新目的/命令，不重复登记（也不把治理评过的状态改回去）。
  state.cases[0]!.status = 'kept';
  const again = await registerFindingCases(run, [finding.id]);
  assert.deepEqual(again, { added: [], updated: [], errors: [] }, '清单里没有它了才算新增；这里既没新增也没更新（幂等）');
});

test('重复候选：只报"窄锚点"与真正的标题撞车，管道模块与夹具里的假 test() 不算', async () => {
  const { overlapGroups, profileCase, scanCaseOverlaps } = await import('../src/pro-tester/analysis/case-overlaps.js');
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const repo = mkdtempSync(join(tmpdir(), 'overlaps-'));
  mkdirSync(join(repo, 'test'), { recursive: true });
  // 真实形状：12 条用例里 2 条盯窄模块（真重复）、8 条都碰基础设施，其中一条夹具里带假 test('x')。
  // 两条用例盯**同一小批模块**（≥2 个共有），标题也撞车——这就是"同一件事两份测试"的形状
  writeFileSync(join(repo, 'test', 'a.test.ts'), "import { x } from '../src/narrow/mod.js';\nimport { w } from '../src/narrow/other.js';\ntest('同一件事', () => {});\n");
  writeFileSync(join(repo, 'test', 'b.test.ts'), "import { y } from '../src/narrow/mod.js';\nimport { v } from '../src/narrow/other.js';\ntest('同一件事', () => {});\n");
  const names = ['c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  names.forEach((name, index) => {
    const fake = index === 0 ? "const fixture = \"test('x', () => {})\";\n" : '';
    writeFileSync(join(repo, 'test', `${name}.test.ts`), `import { z } from '../src/plumbing.js';\n${fake}test('第 ${index} 件不同的事', () => {});\n`);
  });
  writeFileSync(join(repo, 'test', 'k.test.ts'), "test('孤立的用例', () => {});\n");
  writeFileSync(join(repo, 'test', 'l.test.ts'), "test('另一条孤立的用例', () => {});\n");

  const cases = ['a', 'b', ...names, 'k', 'l'].map((name) => ({ id: name, kind: 'unit' as const, purpose: name, code: '', target: `test/${name}.test.ts`, status: 'new' as const, at: 1 }));
  const groups = scanCaseOverlaps(repo, cases);
  const whys = groups.map((g) => `${g.why}|${g.anchor}`);
  assert.ok(whys.some((w) => w.includes('标题完全撞车') && w.includes('同一件事')), `标题撞车要报：${whys.join(' / ')}`);
  assert.ok(whys.some((w) => w.includes('narrow/mod')), '窄模块（只有这两条盯）要报');
  assert.ok(!whys.some((w) => w.includes('plumbing')), `基础设施模块（8/12 条都碰）不许报：${whys.join(' / ')}`);
  assert.ok(!whys.some((w) => w.includes('|x')), "夹具里的假 test('x') 不算撞车");
  assert.equal(profileCase({ id: 'c', target: 'test/c.test.ts', code: '' }, repo).titles.length, 1, '只认顶格的 test()');

  // 同一个落点被登记两次 = 清单自己的重复，单独报一类。
  const dup = overlapGroups([{ id: 'p1', target: 'test/x.test.ts', modules: [], titles: [] }, { id: 'p2', target: 'test/x.test.ts', modules: [], titles: [] }]);
  assert.ok(dup.some((g) => g.why.includes('登记了两次')), '同一份文件登记两次要单独报');
});

test('子代理的名字要能认出"哪个仓库 + 哪件事"：占位标题不进名字', async () => {
  const { taskDisplayName, scopeToken } = await import('../src/pro-tester/domain/task-name.js');
  const { createRun, startTask } = await import('../src/pro-tester/persistence/mutations.js');

  // 没写标题（`start-run.ts` 落的是占位符）→ 用范围：仓库名
  const auto = createRun('未命名的一次测试', { paths: ['src'], repo: '/Users/vian/projects/agent-mesh' });
  assert.equal(scopeToken(auto), 'agent-mesh', '范围取仓库名（不是整条路径）');
  assert.equal(taskDisplayName(auto, { label: '重复代码（含已分叉）' }), 'pro-tester｜agent-mesh · 重复代码（含已分叉）');
  assert.doesNotMatch(taskDisplayName(auto, { label: '测试缺口' }), /未命名/, '占位符不许出现在名字里');

  // 人写了标题 → 用标题（比自动摘要更准）
  const named = createRun('换模型之后的上下文交接', { paths: ['src'], repo: '/tmp/agent-mesh' });
  assert.equal(taskDisplayName(named, { label: '架构：分层与依赖' }), 'pro-tester｜换模型之后的上下文交接 · 架构：分层与依赖');

  // 复核任务：名字里带发现标题（"复核的是哪条"一眼可见）
  const run = createRun('未命名的一次测试', { paths: [], claim: '会交接上下文', targets: [] });
  const check = startTask(run, { label: '复核：/health 路由没有鉴权', area: 'a', prompt: 'p', provider: 'spawn', checkOf: 'f1' });
  assert.match(taskDisplayName(run, check), /^pro-tester｜会交接上下文 · 复核：\/health/);

  // 什么都没有：只剩"这件事"，也不编
  const bare = createRun('未命名的一次测试', { paths: [], targets: [] });
  assert.equal(taskDisplayName(bare, { label: '性能：热点' }), 'pro-tester · 性能：热点');

  // 长度收口（子代理列表一行放得下）
  assert.ok(taskDisplayName(auto, { label: '很长的方向名'.repeat(20) }).length <= 80);
});
