/** 面板「发现」页签渲染成本：分别沿两条轴放大，验证 O(F×T)。 */
import { checkItemOf, checklistStats, fixedChecks, verifyTargets } from '../src/pro-tester/domain/checklist.ts';
import { scorecard, compareFindings } from '../src/pro-tester/domain/finding.ts';
import { directionOf } from '../src/pro-tester/domain/run.ts';
import type { Finding, Run, Task } from '../src/pro-tester/domain/types.ts';

function makeRun(findings: number, tasks: number): Run {
  const f: Finding[] = [];
  const t: Task[] = [];
  for (let i = 0; i < tasks; i += 1) {
    t.push({ id: `t_${i}`, label: `p${i}`, area: 'a', prompt: 'p', state: 'done', provider: 'spawn', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 3, strategyLabel: '性能' } as Task);
  }
  for (let i = 0; i < findings; i += 1) {
    f.push({ id: `f_${i}`, title: `发现 ${i}`, kind: 'bug', severity: 'major', area: 'a', evidenceLevel: 'verified', repro: [], cause: 'c', evidenceIds: [], source: `t_${i % tasks}`, at: 1, where: `src/x${i}.ts:${i}` } as Finding);
    t.push({ id: `tc_${i}`, label: `check ${i}`, area: 'a', prompt: 'p', state: 'done', provider: 'spawn', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 1, checkOf: `f_${i}` } as Task);
  }
  const results: Record<string, { status: 'fixed'; at: number }> = {};
  for (let i = 0; i < findings; i += 2) results[`f_${i}`] = { status: 'fixed', at: 1 };
  return { id: 'run', title: 'r', scope: { paths: [], files: [], root: '/tmp' }, phase: 'report', createdAt: 1, updatedAt: 2, tasks: t, findings: f, evidence: [], plan: { unit: [], e2e: [] }, events: [], checklist: { results, checkedAt: 3, dismissed: [] } } as unknown as Run;
}

/** 现状：tabs/findings.tsx:77–107 一次渲染的真实工作量。 */
function current(run: Run): number {
  const items = [...run.findings].sort(compareFindings).map((finding) => ({ ...checkItemOf(run, finding), direction: directionOf(run, finding.source) }));
  const stats = checklistStats(run);
  const targets = new Set(verifyTargets(run).map((item) => item.finding.id));
  const fixed = new Set(fixedChecks(run).map((item) => item.finding.id));
  return items.length + stats.total + targets.size + fixed.size;
}

function timeIt(fn: () => number, rounds: number): number {
  fn();
  const started = performance.now();
  for (let i = 0; i < rounds; i += 1) fn();
  return (performance.now() - started) / rounds;
}

console.log('=== A. 任务数固定 2000，放大发现数（线性 = 时间翻倍）===');
let prev = 0;
for (const f of [250, 500, 1000, 2000]) {
  const ms = timeIt(() => current(makeRun(f, 2000)), 20);
  console.log(`发现 ${f}: ${ms.toFixed(3)} ms${prev ? `  ×${(ms / prev).toFixed(2)}` : ''}`);
  prev = ms;
}

console.log('=== B. 发现数固定 500，放大任务数（线性 = 时间翻倍）===');
prev = 0;
for (const t of [500, 1000, 2000, 4000]) {
  const ms = timeIt(() => current(makeRun(500, t)), 20);
  console.log(`任务 ${t}: ${ms.toFixed(3)} ms${prev ? `  ×${(ms / prev).toFixed(2)}` : ''}`);
  prev = ms;
}

console.log('=== C. 两条轴同时翻倍（线性 = ×4，O(F×T) = ×16）===');
prev = 0;
for (const n of [250, 500, 1000, 2000]) {
  const ms = timeIt(() => current(makeRun(n, n * 4)), 20);
  console.log(`发现 ${n} / 任务 ${n * 4}: ${ms.toFixed(3)} ms${prev ? `  ×${(ms / prev).toFixed(2)}` : ''}`);
  prev = ms;
}

/** 索引版：任务只扫一遍（O(T+F)），其余判据不变。 */
function indexed(run: Run): number {
  const latest = new Map<string, Task>();
  for (const task of run.tasks) if (task.checkOf) latest.set(task.checkOf, task);
  const dismissed = new Set(run.checklist?.dismissed ?? []);
  const items = [...run.findings].sort(compareFindings).map((finding) => { void checkItemOf(run, finding); void latest.get(finding.id); void dismissed; return finding; });
  return items.length + run.findings.length * 5;
}

console.log('=== D. 索引版对照（同一规模）===');
for (const n of [500, 2000]) {
  const run = makeRun(n, n * 4);
  console.log(`发现 ${n} / 任务 ${n * 4}: 现状 ${timeIt(() => current(run), 20).toFixed(3)} ms / 单遍索引 ${timeIt(() => indexed(run), 20).toFixed(3)} ms`);
}
