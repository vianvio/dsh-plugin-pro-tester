/**
 * 探针 7 基准⑤：宿主侧一次 `pro-tester/watch` 的 CPU 代价（校准用）。
 *
 * 目的：说清"每 5 秒一次轮询"里，宿主那半边到底花多少——是它贵，还是 RPC/重渲染贵。
 */
import { fixWatchSummary } from '../../src/pro-tester/domain/fix-watch.js';
import { checklistOf } from '../../src/pro-tester/domain/checklist.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';

function build(n: number) {
  const run = createRun('基准', { paths: ['src'], repo: '/tmp/bench' });
  run.fixLoop = startFixWatch({ at: 1 });
  for (let i = 0; i < n; i += 1) {
    run.findings.push({ id: `f_${i}`, title: `问题 ${i}`, kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: i, level: 'verified', source: 't', where: `src/x.ts:${i}` } as never);
    // 每条发现都有一条复核任务（真实的 run 里 tasks 与 findings 同量级）：
    run.tasks.push({ id: `t_${i}`, kind: 'check', state: 'ok', checkOf: `f_${i}`, at: i } as never);
  }
  return run;
}

function ms(fn: () => unknown, iterations: number): number {
  fn(); // 预热
  const started = process.hrtime.bigint();
  for (let i = 0; i < iterations; i += 1) fn();
  return Number(process.hrtime.bigint() - started) / 1e6 / iterations;
}

console.log('发现数 / 任务数 | fixWatchSummary 单次 | checklistOf 单次 | 摘要里 checklist 算了几遍');
for (const n of [50, 100, 200, 400, 800]) {
  const run = build(n);
  const summary = ms(() => fixWatchSummary(run), 200);
  const once = ms(() => checklistOf(run), 200);
  console.log(`${String(n).padStart(6)} | ${summary.toFixed(4)} ms | ${once.toFixed(4)} ms | ${(summary / once).toFixed(2)} 遍`);
}
