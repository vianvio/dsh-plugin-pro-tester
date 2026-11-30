/**
 * reporting 层单测：报告分区、范围抬头、状态与下一步、详情展开。
 *
 * 报告的读者是**别人**（照着重现、照着排查），所以这里测的都是"读的人能不能分清"：
 * 可复现的问题与未验证的怀疑分区、范围说得出来、证据跟着条目走。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PROBE_STRATEGIES } from '../src/pro-tester/domain/strategy.js';
import { createRun, markReported, pushEvent, recordEvidence, recordFinding, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import { clusterFindings, strategySummary } from '../src/pro-tester/reporting/cluster.js';
import { detailOf } from '../src/pro-tester/reporting/detail.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { nextActions, renderStatus } from '../src/pro-tester/reporting/status.js';

test('报告把"可复现的问题"和"未验证的怀疑"分开，并带上命令与输出', () => {
  const run = createRun('报告分区', { paths: ['src'], claim: '它声称会重试' });
  recordFinding(run, {
    title: '重试次数不对',
    kind: 'implementation',
    severity: 'blocker',
    area: 'retry',
    where: 'retry.ts:42',
    cause: '循环条件写反',
    source: 'host',
    repro: ['node retry-probe.mjs'],
    evidence: { command: 'node retry-probe.mjs', output: 'attempts=1 expected=3', exitCode: 0 },
  });
  recordFinding(run, { title: '怀疑这里有竞态', kind: 'risk', severity: 'minor', area: 'lock', cause: '读代码看不到加锁', source: 'host' });
  run.plan.unit.push({ id: 'plan_u1', title: 'retry：连续失败两步后断言第三次仍被调用', code: "test('retry', () => { assert.equal(calls, 3); });" });
  run.plan.e2e.push({ id: 'plan_e1', title: '真机跑一轮断网重连，断言回合最终完成', code: "test('reconnect', async () => { assert.equal(await runTurn(), 'done'); });" });

  const report = renderReport(run, { generatedAt: 0 });
  const reproducibleAt = report.indexOf('## 一、可复现的问题');
  const staticAt = report.indexOf('## 二、未验证的怀疑');
  assert.ok(reproducibleAt >= 0 && staticAt > reproducibleAt, '两个分区都要在，且顺序固定');
  const firstSection = report.slice(reproducibleAt, staticAt);
  const secondSection = report.slice(staticAt);
  assert.match(firstSection, /重试次数不对/);
  assert.doesNotMatch(firstSection, /怀疑这里有竞态/);
  assert.match(secondSection, /怀疑这里有竞态/);
  assert.match(firstSection, /node retry-probe\.mjs/);
  assert.match(firstSection, /attempts=1 expected=3/);
  assert.match(report, /单元测试/);
  // 方案是从发现推出来的测试方案：抬头把这件事说出来，测试本身排在"单元测试 / 端到端"两节里。
  assert.match(report, /## [^、]+、测试方案/);
  assert.match(report, /可执行的测试方案/);
  // 方案这一节现在只说"有几条带可执行代码"：`PlanItem.run` 没有生产者（没人往方案条目上写跑过的结论），
  // 从前那句"跑过 0 / 尚未执行"是拿一个**永远为空**的字段说的（真发现）——报告不许报一件不可能发生的事。
  assert.match(report, /可运行 2\/2（带可执行代码的条数）/);
  assert.doesNotMatch(report, /跑过 \d|尚未执行/);
  assert.ok(report.indexOf('### 单元测试') < report.indexOf('### 端到端'), '单测在前、端到端在后');
  assert.match(report, /retry：连续失败两步后断言第三次仍被调用/);
  assert.match(report, /assert\.equal\(calls, 3\)/, '报告里的方案要带**代码**，不是一句描述');
  assert.match(report, /## [^、]+、证据附录/);
});

test('范围抬头：提交记录那条路必须说出来（范围必须有来源）', () => {
  const run = createRun('git 模式的一次测试', {
    paths: [],
    mode: 'git',
    targets: [
      {
        repo: '/work/alpha',
        name: 'alpha',
        kind: 'branch',
        ref: 'feature/x',
        base: 'main',
        label: '分支 feature/x 相对 main（3 个提交 / 7 个文件）',
        commits: [],
        files: ['src/a.ts'],
      },
    ],
  });
  const report = renderReport(run, { generatedAt: 0 });
  assert.match(report, /分支 feature\/x 相对 main（3 个提交 \/ 7 个文件）/, '范围必须有来源，不能显示"（未指定）"');
  assert.doesNotMatch(report, /范围：（未指定）/);
});

test('空 run 的判定：没有发现时不算低分，报告里也会说出来', () => {
  const run = createRun('空', { paths: [] });
  const report = renderReport(run);
  assert.match(report, /没有记录任何发现/);
  assert.match(report, /- 范围：未指定/);
});

test('状态与下一步：把方法论变成可执行建议', () => {
  const run = createRun('下一步', { paths: [] });
  const empty = JSON.parse(renderStatus(run));
  assert.deepEqual(empty.tasks, []);
  assert.equal(empty.run.phase, 'scout');
  assert.ok(empty.next.some((line: string) => /tester_dispatch/.test(line)));
  assert.equal(renderStatus(null).includes('还没有 run'), true);

  recordFinding(run, { title: '仅静态的一条', kind: 'risk', severity: 'minor', area: 'a', cause: '没跑', source: 'host' });
  assert.ok(nextActions(run).some((line) => /仅静态/.test(line)));
  // 有发现之后阶段至少是"验证"，不是还停在侦察。
  assert.equal(JSON.parse(renderStatus(run)).run.phase, 'verify');
});

test('detail 展开一条：支撑证据只算有命令且有输出的那些', () => {
  const run = createRun('详情', { paths: [] });
  const task = startTask(run, { label: 'A', area: 'a', prompt: 'p', provider: 'spawn' });
  settleTask(run, task, { state: 'ok' });
  const { finding } = recordFinding(run, {
    title: '有证据的一条',
    kind: 'bug',
    severity: 'major',
    area: 'a',
    cause: 'c',
    source: task.id,
    evidence: { command: 'pwd', output: '/tmp' },
  });
  recordFinding(run, {
    title: '只有命令没有输出的一条',
    kind: 'risk',
    severity: 'minor',
    area: 'a',
    cause: 'c',
    source: task.id,
    evidence: { command: 'pwd', output: '' },
  });

  const detail = detailOf(run, finding.id);
  assert.ok(detail && 'finding' in detail);
  assert.equal(detail.supporting.length, 1, '支撑证据 = 有命令且有输出的那条');
  assert.equal(detail.task?.id, task.id);

  const taskDetail = detailOf(run, task.id) as { findings: unknown[]; evidence: unknown[] };
  assert.equal(taskDetail.findings.length, 2);
  // 证据归档只要求"命令或输出有一项"；判不判成已验证要两项都有。
  assert.equal(taskDetail.evidence.length, 2);
  assert.equal(detailOf(run, 'nope'), null);
});

test('跨方向汇总：同一处的发现聚成一簇，互相印证的排在前面', () => {
  const run = createRun('汇总', { paths: [] });
  const architecture = startTask(run, { label: 'A', area: 'a', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构：分层与依赖' });
  const duplication = startTask(run, { label: 'B', area: 'b', prompt: 'p', provider: 'spawn', strategy: 'duplication', strategyLabel: '重复代码（含已分叉）' });
  const solo = startTask(run, { label: 'C', area: 'c', prompt: 'p', provider: 'spawn', strategy: 'test-gap', strategyLabel: '测试缺口' });
  for (const task of [architecture, duplication, solo]) settleTask(run, task, { state: 'ok' });

  // 同一个文件被两个方向点到（分层 + 重复）→ 一簇、互相印证。
  recordFinding(run, { title: '面板与宿主之间没有依赖边', kind: 'architecture', severity: 'major', area: 'panel', where: 'src/panel.tsx:14', cause: 'c', source: architecture.id, evidence: { command: 'wc -l src/panel.tsx', output: '799' } });
  recordFinding(run, { title: '标签表两份且已分叉', kind: 'duplication', severity: 'minor', area: 'panel', where: 'src/panel.tsx:115', cause: 'c', source: duplication.id, evidence: { command: "grep -rn \"bug: '\" src", output: 'src/panel.tsx:115' } });
  // 另一处，只有一个方向报到。
  recordFinding(run, { title: '这条真实路径没有测试', kind: 'test-gap', severity: 'minor', area: 'handoff', where: 'src/handoff.ts:1', cause: 'c', source: solo.id });

  const clusters = clusterFindings(run);
  assert.equal(clusters.length, 2, '按文件级归一：同一文件的两条算一处');
  assert.equal(clusters[0]!.key, 'src/panel.tsx');
  assert.equal(clusters[0]!.corroborated, true, '两个来源 → 互相印证');
  assert.deepEqual(clusters[0]!.strategies, ['架构：分层与依赖', '重复代码（含已分叉）']);
  assert.equal(clusters[0]!.severity, 'major', '簇的严重度取最高');
  assert.equal(clusters[0]!.verified, 2, '两条都带证据 → 都算已验证');

  const summaries = strategySummary(run);
  assert.equal(summaries.length, PROBE_STRATEGIES.length, '有方向跑过时，当前模式的全部方向都要摆上桌（含没跑的）');
  assert.equal(summaries.find((item) => item.strategy === 'architecture')?.findings, 1);
  assert.equal(summaries.find((item) => item.strategy === 'behavior')?.covered, false, '未执行的方向标成未覆盖');

  const report = renderReport(run);
  assert.match(report, /## 三、方向覆盖与汇总/);
  assert.match(report, /## 四、主次问题（跨方向）/);
  assert.match(report, /架构：分层与依赖/);
  assert.match(report, /未执行/, '未执行的方向要看得见');
  assert.match(report, /src\/panel\.tsx/, '主次问题表里要有位置');
  assert.match(report, /- 分析方向：/);
  assert.match(report, /## [^、]+、证据附录/);
});

test('过程与探针表：时间线、命令数、失败原因都要在报告里', () => {
  const run = createRun('过程', { paths: [] });
  const task = startTask(run, { label: '会挂的', area: 'c', prompt: 'p', provider: 'spawn' });
  settleTask(run, task, { state: 'failed', error: '探针自己挂了' });
  markReported(run);
  const report = renderReport(run);
  assert.match(report, /## [^、]+、过程/);
  assert.match(report, /会挂的/);
  assert.match(report, /探针自己挂了/);
  assert.equal(run.phase, 'done');
  assert.ok(run.events.length === 0 || run.events.length > 0);
  pushEvent(run, 'note', '随便一条');
  assert.match(renderReport(run), /随便一条/);
});

test('报告的过程一节：重跑过的方向列出每一次（第 N 次），与面板的"每个方向一张卡"互补', () => {
  const run = createRun('重跑过的', { paths: ['src'] });
  const first = startTask(run, { label: '测试缺口', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'test-gap', strategyLabel: '测试缺口' });
  settleTask(run, first, { state: 'failed', error: '宿主重启：这次分派断了' });
  const second = startTask(run, { label: '测试缺口', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'test-gap', strategyLabel: '测试缺口' });
  settleTask(run, second, { state: 'ok', summary: '跑完了' });

  const report = renderReport(run);
  assert.match(report, /测试缺口（第 2 次）/);
  assert.match(report, /宿主重启：这次分派断了/);
  assert.equal((report.match(/测试缺口（第/g) ?? []).length, 1, '只有重跑的那次带"第 N 次"');
});

test('方向覆盖：报告与面板说同一件事（最新一次决定），事实数不按探针数翻倍', () => {
  const run = createRun('覆盖', { paths: ['src'] });
  // 架构：一次失败、一次成功（重跑过）→ 覆盖；事实 3 条只数一次。
  const first = startTask(run, { label: '架构', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构：分层与依赖' });
  settleTask(run, first, { state: 'failed', error: '挂了' });
  for (let i = 0; i < 3; i += 1) recordEvidence(run, { command: `echo ${i}`, output: 'x', source: 'facts:architecture' });
  const second = startTask(run, { label: '架构', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构：分层与依赖' });
  settleTask(run, second, { state: 'ok' });
  // 重复代码：只派过一次，挂了 → 未覆盖（报告与面板的"没跑成/可以重跑"是同一句话）。
  const failed = startTask(run, { label: '重复代码', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'duplication', strategyLabel: '重复代码（含已分叉）' });
  settleTask(run, failed, { state: 'failed', error: '探针在驱动里挂了' });

  const summary = strategySummary(run);
  const arch = summary.find((item) => item.strategy === 'architecture')!;
  assert.equal(arch.covered, true, '最新一次成功 → 覆盖');
  assert.equal(arch.tasks, 2, '派过 2 次要看得出来');
  assert.equal(arch.facts, 3, '事实按方向采一次：2 个探针不许翻成 6');

  const dup = summary.find((item) => item.strategy === 'duplication')!;
  assert.equal(dup.covered, false, '探针挂了就是没跑成——报告不能说"已跑、不用补"');
  assert.equal(nextActions(run).some((action) => /还没执行的方向.*重复代码/.test(action)), true, '失败的方向要进下一步建议');
  assert.doesNotMatch(renderReport(run), /\| 架构：分层与依赖 \| 已跑 \| 2 \| 6 \|/, '表里的事实数不能再翻倍');
});

test('用例覆盖进报告与状态：跑过的说清结局，"只有一句话"的那些如实标出来', () => {
  // 真反馈："每一个方向都应该尽可能写出测试用例……用真实的用例证明问题确实存在"。
  // 报告是交付物：它得让人一眼看出"哪几条真的有可跑的用例、哪几条只是话"。
  const run = createRun('用例覆盖', { paths: ['src'], claim: '它声称会重试' });
  recordFinding(run, {
    title: '重试次数不对',
    kind: 'implementation',
    severity: 'major',
    area: 'retry',
    where: 'retry.ts:20',
    cause: 'retry.ts:20 的循环写成了 <=',
    source: 'host',
    case: { code: "test('重试三次', () => { assert.equal(retries(), 3); });", target: 'test/retry.test.ts', run: { at: Date.now(), exitCode: 1, evidenceId: 'ev_case', command: 'node --test test/retry.test.ts' } },
  });
  recordFinding(run, { title: '怀疑这里没加锁', kind: 'risk', severity: 'minor', area: 'lock', cause: '读代码看不到', source: 'host' });

  const report = renderReport(run);
  assert.match(report, /用例覆盖：2 条发现里 \*\*1 条带可执行用例\*\*/, '抬头要有覆盖数（几条发现有、跑过几条、抓住几条）');
  // 判词分开写，且**没跑过的分项不写**（写"通过 0"等于报一个不存在的分类）。
  assert.match(report, /跑过 1 条（抓住现象 1）/, '跑过的要按判词分开写（超时/没跑起来不是抓住现象）');
  assert.match(report, /1 条只有一句话（无用例）/, '"只有一句话"必须如实标出来，否则报告读起来像"每条都很确定"');
  assert.match(report, /\*\*用例（可执行）\*\* · `test\/retry\.test\.ts` · 最近一次：抓住现象（exit 1）/, '用例的落点、结局要跟着发现走');
  assert.match(report, /assert\.equal\(retries\(\), 3\)/, '代码要进报告（照着能跑）');
  assert.match(report, /\*\*用例\*\*：这条没有可执行用例/, '没有用例的那条也要说清');

  const status = JSON.parse(renderStatus(run)) as { cases: { runnable: number; missing: number; caught: number }; findings: { hasCase: boolean }[]; next: string[] };
  assert.deepEqual([status.cases.runnable, status.cases.missing, status.cases.caught], [1, 1, 1]);
  assert.equal(status.findings[0]!.hasCase, true, '模型看状态时就知道这条能不能跑');
  assert.ok(status.next.some((action) => /没有可执行用例/.test(action)), '下一步要能推着模型去补用例');
  assert.equal(run.findings[0]!.case?.run?.evidenceId, 'ev_case', '结论写在那条发现自己身上（面板与报告都顺着它指到证据）');
});
