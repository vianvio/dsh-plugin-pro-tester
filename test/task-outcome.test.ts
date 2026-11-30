/**
 * 任务结局的**单一判据**回归：同一份 run 在报告、面板（过程/方向条）、待检查清单里必须给出同一组数字，
 * 且 `aborted` 必须有归宿（真发现 f_041f6de4 / f_8ea3b8a8 / f_b771aae1）。
 *
 * 这些断言在旧代码上是红的：报告抬头只数 ok/failed（3 个任务写成"1 完成 / 1 失败"，分项和 2≠总数 3）、
 * 过程页把 aborted 折进失败、方向条把 aborted 显示成 failed、两个自定义探针被并进 `(custom)` 桶。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EMPTY_RUN, taskFailed, taskOutcome, taskSucceeded, taskTally } from '../src/pro-tester/domain/run.js';
import { checkItemOf, checklistStats } from '../src/pro-tester/domain/checklist.js';
import { createRun, recordFinding, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import { strategySummary } from '../src/pro-tester/reporting/cluster.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { ProTesterPanel } from '../src/pro-tester/panel/index.js';
import { ProcessTab } from '../src/pro-tester/panel/tabs/process.js';
import { DirectionBar, ALL_DIRECTIONS, DEFAULT_PROBE_DIRECTIONS } from '../src/pro-tester/panel/direction-bar.js';
import { STRATEGY_IDS } from '../src/pro-tester/domain/strategy.js';
import type { Finding } from '../src/pro-tester/domain/types.js';

const task = (id: string, state: 'queued' | 'running' | 'ok' | 'failed' | 'aborted') => ({ id, label: id, area: 'a', prompt: 'p', state, provider: 'spawn', startedAt: 0, findingIds: [], evidenceIds: [], commandsRun: 0 });

test('taskOutcome / taskFailed / taskSucceeded：每个 TaskState 都有归宿', () => {
  assert.equal(taskOutcome(task('q', 'queued')), 'active');
  assert.equal(taskOutcome(task('r', 'running')), 'active');
  assert.equal(taskOutcome(task('o', 'ok')), 'ok');
  assert.equal(taskOutcome(task('f', 'failed')), 'failed');
  assert.equal(taskOutcome(task('a', 'aborted')), 'aborted');
  assert.equal(taskSucceeded(task('o', 'ok')), true);
  assert.equal(taskSucceeded(task('a', 'aborted')), false);
  assert.equal(taskFailed(task('f', 'failed')), true);
  assert.equal(taskFailed(task('a', 'aborted')), true, '中止也是"落定但没跑成"');
  assert.equal(taskFailed(task('r', 'running')), false, '还在跑不算失败');
});

test('taskTally：分项之和恒等于总数（aborted 不许从统计里消失）', () => {
  const tally = taskTally([task('q', 'queued'), task('r', 'running'), task('o', 'ok'), task('f', 'failed'), task('a', 'aborted')]);
  assert.deepEqual(tally, { total: 5, ok: 1, failed: 1, aborted: 1, active: 2 });
  assert.equal(tally.ok + tally.failed + tally.aborted + tally.active, tally.total);
});

test('同一份 run：报告抬头、过程页、方向条都覆盖 aborted 且分项数与总数对得上', () => {
  const run = createRun('结局', { paths: [] });
  const ok = startTask(run, { label: '架构', area: 'a', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构：分层与依赖' });
  settleTask(run, ok, { state: 'ok' });
  const failed = startTask(run, { label: '重复代码', area: 'b', prompt: 'p', provider: 'spawn', strategy: 'duplication', strategyLabel: '重复代码（含已分叉）' });
  settleTask(run, failed, { state: 'failed', error: '探针挂了' });
  const aborted = startTask(run, { label: '测试缺口', area: 'c', prompt: 'p', provider: 'spawn', strategy: 'test-gap', strategyLabel: '测试缺口' });
  settleTask(run, aborted, { state: 'aborted', error: '宿主重启：这次分派断了' });

  const report = renderReport(run);
  assert.match(report, /探针 3 个（完成 1 \/ 失败 1 \/ 已中止 1）/, '报告抬头：3 个任务必须写出 1+1+1，而不是"1 完成 / 1 失败"');

  const process = renderToStaticMarkup(createElement(ProcessTab, { run } as never));
  assert.match(process, /探针 3 个（完成 1 \/ 失败 1 \/ 已中止 1）/, '过程页与报告同一组数字');

  const bar = renderToStaticMarkup(
    createElement(DirectionBar, { run, busy: false, act: async () => ({}) } as never),
  );
  // 未执行 = 当前模式目标方向数 - 这份 run 里落定的 3 个（已完成/失败/已中止各一）；**别手写数字**。
  const undone = DEFAULT_PROBE_DIRECTIONS.length - 3;
  assert.match(bar, new RegExp(`方向：已完成 1 · 失败 1 · 已中止 1 · 执行中 0 · 未执行 ${undone}`), '方向条：aborted 有自己的状态');
  assert.match(bar, new RegExp(`补跑未完成的（${DEFAULT_PROBE_DIRECTIONS.length - 1}）`), '未完成 = 未执行 + 失败 + 已中止（不含已完成）');

  const panel = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => ({ run, parallelism: { available: false, providers: [] } }), state: { run, parallelism: { available: false, providers: [] } } } as never));
  assert.match(panel, new RegExp(`方向：已完成 1 · 失败 1 · 已中止 1 · 执行中 0 · 未执行 ${undone}`));
  assert.equal(ALL_DIRECTIONS.length, STRATEGY_IDS.length, '方向清单只有一份：domain/strategy.ts 的 STRATEGY_IDS');
});

test('待检查清单：中止的复核任务算"这次没验成"，不是"验过了"', () => {
  const run = EMPTY_RUN('run_aborted_check', '复核中止', { paths: [] });
  const finding: Finding = {
    id: 'f_x',
    title: '一条发现',
    kind: 'bug',
    severity: 'major',
    area: 'a',
    evidenceLevel: 'static',
    repro: [],
    cause: 'c',
    evidenceIds: [],
    source: 'host',
    at: 0,
  };
  run.findings.push(finding);
  const check = startTask(run, { label: '复核：一条发现', area: 'a', prompt: 'p', provider: 'spawn', checkOf: finding.id });
  settleTask(run, check, { state: 'aborted', error: '宿主重启' });
  const item = checkItemOf(run, finding);
  assert.equal(item.checkFailed, true, 'aborted 的复核任务也要标出"这次没验成"');
  assert.equal(item.checkError, '宿主重启');
  assert.equal(item.status, 'open', '没拿到结论就还是待检查');
  assert.equal(checklistStats(run).checking, 0);
});

test('自定义探针各算一条：一失败一成功不会被并成 covered=true（方向名走 directionOf）', () => {
  const run = createRun('自定义', { paths: [] });
  const first = startTask(run, { label: '自定义甲', area: 'a', prompt: 'p', provider: 'spawn' });
  settleTask(run, first, { state: 'failed', error: '挂了' });
  const second = startTask(run, { label: '自定义甲', area: 'a', prompt: 'p', provider: 'spawn' });
  settleTask(run, second, { state: 'ok' });
  recordFinding(run, { title: '宿主记的', kind: 'risk', severity: 'minor', area: 'a', cause: 'c', source: 'host' });

  const summaries = strategySummary(run);
  const customs = summaries.filter((item) => item.custom && item.strategy.startsWith('task:'));
  assert.equal(customs.length, 2, '两条自定义探针各算一条（不并成一个桶）');
  assert.deepEqual(customs.map((item) => item.covered).sort(), [false, true], '失败那条 remains 未覆盖，成功那条才是覆盖');
  assert.equal(customs.every((item) => item.label === '自定义探针'), true, '方向名走 directionOf，不另写一套取名');
  const host = summaries.find((item) => item.strategy === 'host');
  assert.equal(host?.label, '宿主', '宿主发现的方向名与面板/状态同一份判据（不是"宿主/自定义"）');
  assert.equal(host?.custom, true, '宿主不是分析方向，不混进方向覆盖表');
});
