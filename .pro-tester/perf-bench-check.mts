/**
 * 复核任务的反向线性扫描：`domain/checklist.ts:79 latestCheckTask` 每条发现从 run.tasks 末尾倒着找。
 * 从未复核过的发现（真实 run 里最常见）找不到 → 每条都扫完整个 tasks 数组。
 */
import { checkItemOf, checklistStats, fixedChecks, verifyTargets } from '../src/pro-tester/domain/checklist.ts';
import { scorecard, compareFindings } from '../src/pro-tester/domain/finding.ts';
import { directionOf } from '../src/pro-tester/domain/run.ts';
import type { Finding, Run, Task } from '../src/pro-tester/domain/types.ts';

/** checked: 有多少比例的发现有复核任务；其余从未复核（扫描会走到底）。 */
function makeRun(findings: number, tasks: number, checkedShare = 0): Run {
  const f: Finding[] = [];
  const t: Task[] = [];
  for (let i = 0; i < tasks; i += 1) {
    t.push({ id: `t_${i}`, label: `p${i}`, area: 'a', prompt: 'p', state: 'done', provider: 'spawn', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 3, strategyLabel: '性能' } as Task);
  }
  for (let i = 0; i < findings; i += 1) {
    f.push({ id: `f_${i}`, title: `发现 ${i}`, kind: 'bug', severity: 'major', area: 'a', evidenceLevel: 'verified', repro: [], cause: 'c', evidenceIds: [], source: `t_${i % tasks}`, at: 1, where: `src/x${i}.ts:${i}` } as Finding);
    if (i < findings * checkedShare) {
      t.push({ id: `tc_${i}`, label: `check ${i}`, area: 'a', prompt: 'p', state: 'done', provider: 'spawn', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 1, checkOf: `f_${i}` } as Task);
    }
  }
  const results: Record<string, { status: 'fixed'; at: number }> = {};
  for (let i = 0; i < findings * checkedShare; i += 2) results[`f_${i}`] = { status: 'fixed', at: 1 };
  return { id: 'run', title: 'r', scope: { paths: [], files: [], root: '/tmp' }, phase: 'report', createdAt: 1, updatedAt: 2, tasks: t, findings: f, evidence: [], plan: { unit: [], e2e: [] }, events: [], checklist: { results, checkedAt: 3, dismissed: [] } } as unknown as Run;
}

function current(run: Run): string {
  const items = [...run.findings].sort(compareFindings).map((finding) => ({ ...checkItemOf(run, finding), direction: directionOf(run, finding.source) }));
  const stats = checklistStats(run);
  const targets = verifyTargets(run).map((item) => item.finding.id);
  const fixed = fixedChecks(run).map((item) => item.finding.id);
  const cards = scorecard(run);
  return `${items.map((i) => `${i.finding.id}:${i.status}:${i.direction}`).join(',')}|${JSON.stringify(stats)}|${targets.join(',')}|${fixed.join(',')}|${cards.total}`;
}

/** 索引版：tasks 只扫一遍 + checklistOf 只算一次（结果与现状逐字相同）。 */
function indexed(run: Run): string {
  const latest = new Map<string, Task>();
  for (const task of run.tasks) if (task.checkOf) latest.set(task.checkOf, task);
  const direction = new Map<string, string>();
  for (const task of run.tasks) if (task.strategyLabel) direction.set(task.id, task.strategyLabel);
  const items = [...run.findings].sort(compareFindings).map((finding) => {
    const result = run.checklist?.results?.[finding.id];
    const last = latest.get(finding.id);
    const checking = Boolean(last && (last.state === 'queued' || last.state === 'running'));
    const checkFailed = !checking && last !== undefined && last.state === 'failed';
    return {
      finding,
      status: result ? result.status : 'open',
      ...(checking ? { checking: true } : {}),
      ...(checkFailed ? { checkFailed: true } : {}),
      direction: direction.get(finding.source) ?? (finding.source === 'host' ? '宿主' : '自定义探针'),
    };
  });
  const stats = { total: items.length, dismissed: run.checklist?.dismissed?.length ?? 0, open: 0, fixed: 0, unfixed: 0, unclear: 0, obsolete: 0, checking: 0, checkedAt: run.checklist?.checkedAt };
  const targets: string[] = [];
  const fixed: string[] = [];
  for (const item of items) {
    if (item.status === 'open') { stats.open += 1; targets.push(item.finding.id); }
    else if (item.status === 'fixed') { stats.fixed += 1; fixed.push(item.finding.id); }
    else if (item.status === 'unfixed') { stats.unfixed += 1; targets.push(item.finding.id); }
    else if (item.status === 'obsolete') stats.obsolete += 1;
    else stats.unclear += 1;
    if (item.checking) stats.checking += 1;
  }
  const cards = scorecard(run);
  return `${items.map((i) => `${i.finding.id}:${i.status}:${i.direction}`).join(',')}|${JSON.stringify(stats)}|${targets.join(',')}|${fixed.join(',')}|${cards.total}`;
}

function timeIt(fn: () => string, rounds: number): number {
  fn();
  const started = performance.now();
  for (let i = 0; i < rounds; i += 1) fn();
  return (performance.now() - started) / rounds;
}

console.log('=== 等价性：索引版与现状的输出逐字相同？ ===');
for (const [f, t, share] of [[52, 300, 0], [52, 300, 0.5], [200, 1000, 0.3]] as [number, number, number][]) {
  const run = makeRun(f, t, share);
  console.log(`发现 ${f} / 任务 ${t} / 复核覆盖 ${share}: ${current(run) === indexed(run) ? '一致' : '不一致'}`);
}

console.log('=== A. 任务数固定 2000、复核覆盖 0（真实 run 的initial状态）：发现数 ×2 → 线性应 ×2 ===');
let prev = 0;
for (const f of [250, 500, 1000, 2000]) {
  const run = makeRun(f, 2000, 0);
  const ms = timeIt(() => current(run), 20);
  console.log(`发现 ${f}: ${ms.toFixed(3)} ms${prev ? `  ×${(ms / prev).toFixed(2)}` : ''}`);
  prev = ms;
}

console.log('=== B. 发现数固定 500、复核覆盖 0：任务数 ×2 ===');
prev = 0;
for (const t of [500, 1000, 2000, 4000]) {
  const run = makeRun(500, t, 0);
  const ms = timeIt(() => current(run), 20);
  console.log(`任务 ${t}: ${ms.toFixed(3)} ms${prev ? `  ×${(ms / prev).toFixed(2)}` : ''}`);
  prev = ms;
}

console.log('=== C. 索引版对照（复核覆盖 0） ===');
for (const [f, t] of [[500, 2000], [2000, 8000]] as [number, number][]) {
  const run = makeRun(f, t, 0);
  console.log(`发现 ${f} / 任务 ${t}: 现状 ${timeIt(() => current(run), 20).toFixed(3)} ms / 索引版 ${timeIt(() => indexed(run), 20).toFixed(3)} ms`);
}
