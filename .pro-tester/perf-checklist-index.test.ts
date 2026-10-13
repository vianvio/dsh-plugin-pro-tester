/**
 * 性能：`domain/checklist.ts` 的 `checkItemOf` 每条发现都调 `latestCheckTask`——从 `run.tasks`
 * **末尾倒着线性找**那条复核任务。从未复核过的发现（一次 run 开始时的常态）要找穿整个数组，
 * 于是"构建一次清单"是 O(发现数 × 任务数)；而面板「发现」页签**一次渲染里构建 5 遍**
 * （items 的 map + checklistStats + verifyTargets + fixedChecks）。
 *
 * 断言的是**正确行为**：构建一次清单的耗时只该随发现数增长，不该随**任务数**增长
 * （任务数 ×4，时长不该跟着 ×4）。这条跑失败 = O(F×T) 被抓住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkItemOf, checklistStats, fixedChecks, verifyTargets } from '../src/pro-tester/domain/checklist.js';
import { compareFindings } from '../src/pro-tester/domain/finding.js';
import type { Finding, Run, Task } from '../src/pro-tester/domain/types.js';

/** 一份"发现都已记录、复核任务一部分跑过"的 run：和真实 run 同形。 */
function makeRun(findings: number, tasks: number, checkedShare = 0): Run {
  const list: Finding[] = [];
  const jobs: Task[] = [];
  for (let i = 0; i < tasks; i += 1) {
    jobs.push({ id: `t_${i}`, label: `探针 ${i}`, area: 'src', prompt: 'p', state: 'ok', provider: 'spawn', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 3, strategyLabel: '性能' } as Task);
  }
  for (let i = 0; i < findings; i += 1) {
    list.push({ id: `f_${i}`, title: `发现 ${i}`, kind: 'bug', severity: 'major', area: 'src', evidenceLevel: 'verified', repro: [], cause: '根因', evidenceIds: [], source: `t_${i % tasks}`, at: 1, where: `src/x${i}.ts:1` } as Finding);
    if (i < findings * checkedShare) {
      jobs.push({ id: `tc_${i}`, label: `复核 ${i}`, area: 'src', prompt: 'p', state: 'ok', provider: 'spawn', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 1, checkOf: `f_${i}` } as Task);
    }
  }
  return { id: 'run', title: 'r', scope: { paths: [], files: [], root: '/tmp' }, phase: 'report', createdAt: 1, updatedAt: 2, tasks: jobs, findings: list, evidence: [], plan: { unit: [], e2e: [] }, events: [], checklist: { results: {}, checkedAt: 3, dismissed: [] } } as unknown as Run;
}

/** 面板「发现」页签一次渲染里与清单有关的全部工作量。 */
function buildChecklistWork(run: Run): number {
  const items = [...run.findings].sort(compareFindings).map((finding) => checkItemOf(run, finding));
  checklistStats(run);
  verifyTargets(run);
  fixedChecks(run);
  return items.length;
}

function measure(run: Run, rounds = 3): number {
  buildChecklistWork(run);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < rounds; i += 1) {
    const t0 = performance.now();
    buildChecklistWork(run);
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

test('构建一次清单的耗时不该随任务数增长（每条发现倒扫 run.tasks = O(发现×任务)）', () => {
  const findings = 1500;
  const few = makeRun(findings, 1000);
  const many = makeRun(findings, 4000);

  const fewMs = measure(few);
  const manyMs = measure(many);
  console.log(`发现 ${findings} / 任务 1000：一次渲染的清单工作量 ${fewMs.toFixed(1)} ms`);
  console.log(`发现 ${findings} / 任务 4000：一次渲染的清单工作量 ${manyMs.toFixed(1)} ms（任务 ×4）`);

  assert.ok(
    manyMs < fewMs * 2,
    `任务数 ×4 之后构建时长不该跟着 ×${(manyMs / fewMs).toFixed(1)}：${fewMs.toFixed(1)}ms → ${manyMs.toFixed(1)}ms（每多一条任务都要被每条发现多扫一遍）`,
  );
});
