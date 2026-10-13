/** 面板「发现」页签每次渲染的重算成本：O(F×T) 形状量化。 */
import { checkItemOf, checklistStats, fixedChecks, verifyTargets } from '../src/pro-tester/domain/checklist.ts';
import { scorecard } from '../src/pro-tester/domain/finding.ts';
import { directionOf } from '../src/pro-tester/domain/run.ts';
import type { Finding, Run, Task } from '../src/pro-tester/domain/types.ts';

function makeRun(findings: number, tasks: number): Run {
  const f: Finding[] = [];
  const t: Task[] = [];
  for (let i = 0; i < tasks; i += 1) {
    t.push({
      id: `t_${i}`, label: `探针 ${i}`, area: 'a', prompt: 'p', state: i % 8 === 0 ? 'running' : 'done',
      provider: 'spawn', startedAt: Date.now(), findingIds: [], evidenceIds: [], commandsRun: 3,
      ...(i % 3 === 0 ? { strategyLabel: '性能' } : {}),
    } as Task);
  }
  // 每一条发现都挂一个复核任务（真实 run 里「校验完成情况」就是这样追加的），复核任务排在末尾。
  for (let i = 0; i < findings; i += 1) {
    f.push({
      id: `f_${i}`, title: `发现 ${i}`, kind: 'bug', severity: 'major', area: 'a', evidenceLevel: 'verified',
      repro: [], cause: 'c', evidenceIds: [`ev_${i % 200}`], source: `t_${i % tasks}`, at: Date.now() + i,
      where: `src/x${i}.ts:${i}`,
    } as Finding);
    t.push({
      id: `tc_${i}`, label: `复核 ${i}`, area: 'a', prompt: 'p', state: 'done', provider: 'spawn',
      startedAt: Date.now(), findingIds: [], evidenceIds: [], commandsRun: 1, checkOf: `f_${i}`,
    } as Task);
  }
  const results: Record<string, { status: 'fixed'; at: number }> = {};
  for (let i = 0; i < findings; i += 2) results[`f_${i}`] = { status: 'fixed', at: Date.now() };
  return {
    id: 'run', title: 'r', scope: { paths: [], files: [], root: '/tmp' }, phase: 'report',
    createdAt: 1, updatedAt: 2, tasks: t, findings: f, evidence: [], plan: { unit: [], e2e: [] }, events: [],
    checklist: { results, checkedAt: 3, dismissed: [] },
  } as unknown as Run;
}

/** 面板 `tabs/findings.tsx` 一次渲染的真实工作量（第 77–107 行）。 */
function renderWork(run: Run): number {
  const items = [...run.findings]
    .map((finding) => ({ ...checkItemOf(run, finding), direction: directionOf(run, finding.source) }));
  const stats = checklistStats(run);
  const cards = scorecard(run);
  const targets = new Set(verifyTargets(run).map((item) => item.finding.id));
  const fixed = new Set(fixedChecks(run).map((item) => item.finding.id));
  return items.length + stats.total + cards.total + targets.size + fixed.size;
}

const cases: [number, number][] = [[52, 300], [200, 1000], [500, 2000], [2000, 8000], [5000, 20000]];
for (const [f, t] of cases) {
  const run = makeRun(f, t);
  renderWork(run); // 预热
  const rounds = f <= 200 ? 200 : 20;
  const started = performance.now();
  for (let i = 0; i < rounds; i += 1) renderWork(run);
  const ms = (performance.now() - started) / rounds;
  console.log(`发现 ${f} / 任务 ${t}: 一次渲染 ${ms.toFixed(3)} ms（checkItemOf×${f} + 4 次 checklistOf）`);
}
