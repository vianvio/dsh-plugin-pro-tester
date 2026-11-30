/**
 * 方向的**分组与按组覆盖**：平铺的清单看不出"覆盖面缺哪一类"，分组之后才看得出来。
 *
 * 这一条是为漏检复盘补的机制：孤儿宿主那次，9 个方向落在四条不同的轴上，缺的正是"行为"这条轴上
 * 的一格——而清单是平铺的，没人答得上"缺没缺"。所以要求三件事：
 *
 * 1. **每个方向都在某个组里，每个组都不空**（否则"按组看"就没意义）；
 * 2. **按组覆盖的判据只有一份**（`groupCoverage`），报告与面板读同一个数；
 * 3. **整组没人看**要能说出来（`empty`），而且没跑过任何方向的 run 不许显示 0/4。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { STRATEGY_GROUPS, STRATEGY_GROUP_META, STRATEGY_IDS, STRATEGY_META } from '../src/pro-tester/domain/strategy.js';
import { groupCoverage, strategySummary } from '../src/pro-tester/reporting/cluster.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { createRun, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';

test('分组是完备的：每个方向恰好一个组，每个组都有人', () => {
  for (const id of STRATEGY_IDS) {
    const group = STRATEGY_META[id].group;
    assert.ok(STRATEGY_GROUPS.includes(group), `${id} 的组 ${group} 不在 STRATEGY_GROUPS 里`);
    assert.ok(STRATEGY_GROUP_META[group].label.length > 0, `组 ${group} 要有显示名`);
  }
  for (const group of STRATEGY_GROUPS) {
    const members = STRATEGY_IDS.filter((id) => STRATEGY_META[id].group === group);
    assert.ok(members.length >= 2, `组 ${group} 只有一个方向（${members.join('、')}）——那它不该单独成组`);
  }
  // 覆盖面：四组各自的问题要说清（"缺哪一类"靠它判断，不能是空字符串）。
  for (const group of STRATEGY_GROUPS) {
    // "这个组问的是什么"要真写出来（面板的组标题 tooltip 与文档都读它）：太短就等于没写。
    assert.ok(STRATEGY_GROUP_META[group].question.length >= 10, `组 ${group} 的 question 太短：${STRATEGY_GROUP_META[group].question}`);
  }
});

test('按组覆盖：跑过的算覆盖、整组没人看要标出来；没派过方向就不显示 0/N', () => {
  const empty = createRun('没派过方向', { paths: ['src'] });
  assert.deepEqual(groupCoverage(empty), [], '一个方向任务都没有时，不谈覆盖（否则报告里会写满 0/4）');

  const run = createRun('分组覆盖', { paths: ['src'], repo: '/r' });
  const done = startTask(run, { label: '架构', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'architecture' });
  settleTask(run, done, { state: 'ok' });
  const failed = startTask(run, { label: '安全', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'security' });
  settleTask(run, failed, { state: 'failed', error: '挂了' });

  const groups = groupCoverage(run);
  const byGroup = new Map(groups.map((item) => [item.group, item]));
  // 结构：4 个方向，只跑了 architecture → 1/4
  assert.equal(byGroup.get('structure')?.total, 4);
  assert.equal(byGroup.get('structure')?.covered, 1);
  assert.equal(byGroup.get('structure')?.empty, false);
  // 非功能属性：performance + security，security 失败了 → 0/2 且**整组没人看**
  assert.deepEqual({ total: byGroup.get('attribute')?.total, covered: byGroup.get('attribute')?.covered, empty: byGroup.get('attribute')?.empty }, { total: 2, covered: 0, empty: true });
  // 报告里要能读到同一句话（判据一份：`groupCoverage`）
  const report = renderReport(run);
  assert.match(report, /覆盖按组看：.*结构与设计 1\/4/);
  assert.match(report, /非功能属性 0\/2（\*\*这一类没人看\*\*）/);
});

test('改名兼容：旧 id `implementation` 读成今天的 `behavior`（历史 run 不许变成"未登记方向"）', async () => {
  const { strategyIdOf, STRATEGY_IDS: ids, PROBE_STRATEGIES, GOVERNANCE_STRATEGIES } = await import('../src/pro-tester/domain/strategy.js');
  const { strategyById } = await import('../src/pro-tester/analysis/registry.js');
  const { splitStrategies } = await import('../src/pro-tester/dispatch/start-run.js');

  assert.equal(strategyIdOf('implementation'), 'behavior');
  assert.equal(strategyIdOf('behavior'), 'behavior');
  assert.equal(strategyIdOf('没这个方向'), undefined, '不认识的 id 不许猜');
  assert.equal(strategyById('implementation')?.id, 'behavior', '注册表认旧 id');
  // 合法性的唯一判据（`splitStrategies`）：旧 id 归一化后接受，未知仍然拒（不静默丢）。
  assert.deepEqual(splitStrategies(['implementation'], ids), { strategies: ['behavior'], unknown: [] });
  assert.deepEqual(splitStrategies(['implementation', 'nope'], ids), { strategies: ['behavior'], unknown: ['nope'] });

  // 历史 run：任务里存的是旧 id，报告与按组覆盖都要把它算进 behavior，而不是另立一条"未登记方向"。
  const run = createRun('改名前的一次测试', { paths: ['src'], repo: '/r' });
  const task = startTask(run, { label: '旧探针', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'implementation', strategyLabel: '实现错误' });
  settleTask(run, task, { state: 'ok' });
  const summaries = strategySummary(run);
  assert.equal(summaries.filter((item) => item.strategy === 'implementation').length, 0, '旧 id 不该另立一条');
  assert.equal(summaries.find((item) => item.strategy === 'behavior')?.covered, true, '旧 id 的任务要算在 behavior 上');
  assert.equal(summaries.length, PROBE_STRATEGIES.length, '代码探测 run 摆上的桌子是代码探测 11 项（不混入治理组）');
  assert.equal(groupCoverage(run).find((item) => item.group === 'behavior')?.covered, 1);

  const govRun = createRun('套件治理', { paths: [], repo: '/r', mode: 'governance' });
  const govTask = startTask(govRun, { label: '整合', area: '.pro-tester/cases', prompt: 'p', provider: 'spawn', strategy: 'suite-consolidate' });
  settleTask(govRun, govTask, { state: 'ok' });
  assert.equal(strategySummary(govRun).length, GOVERNANCE_STRATEGIES.length, '治理 run 摆上的桌子是治理 3 项');
  assert.deepEqual(groupCoverage(govRun).map((g) => g.group), ['governance']);
});
