import assert from 'node:assert/strict';
import test from 'node:test';
import { checklistOf } from '../../src/pro-tester/domain/checklist.js';
import { fixWatchSummary } from '../../src/pro-tester/domain/fix-watch.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';

// fix-watch.ts:50-51 先 pendingFixItems(run) 再 checklistOf(run).length —— 同一份清单算两遍；
// checklistOf 对每条发现倒扫 run.tasks（checklist.ts:113）→ O(发现数 × 任务数)。
// 断言正确行为：摘要的耗时应当与单次 checklistOf 同量级（算一次清单）。
function build(n: number) {
  const run = createRun('基准', { paths: ['src'], repo: '/tmp/bench' });
  run.fixLoop = startFixWatch({ at: 1 });
  for (let i = 0; i < n; i += 1) {
    run.findings.push({ id: `f_${i}`, title: `问题 ${i}`, kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: i, level: 'verified', source: 't' } as never);
    run.tasks.push({ id: `t_${i}`, kind: 'check', state: 'ok', checkOf: `f_${i}`, at: i } as never);
  }
  return run;
}
function ms(fn: () => unknown, iterations = 200): number {
  fn();
  const started = process.hrtime.bigint();
  for (let i = 0; i < iterations; i += 1) fn();
  return Number(process.hrtime.bigint() - started) / 1e6 / iterations;
}

test('宿主侧一次摘要只该算一遍清单', () => {
  let ratio = 0;
  for (const n of [400, 800]) {
    const run = build(n);
    const summary = ms(() => fixWatchSummary(run));
    const once = ms(() => checklistOf(run));
    ratio = summary / once;
    console.log(`n=${n}: fixWatchSummary ${summary.toFixed(4)}ms / checklistOf ${once.toFixed(4)}ms = ${ratio.toFixed(2)} 倍`);
  }
  assert.ok(ratio <= 1.3, `摘要用了单次清单的 ${ratio.toFixed(2)} 倍：清单算了两遍（应当 1 倍上下）`);
});
