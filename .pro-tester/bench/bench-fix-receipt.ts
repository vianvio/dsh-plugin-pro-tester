/** 剩下的候选热点：fixRequestText 的 obsoleteBlock（evidence.filter × ids.includes）与出报告那一串统计。 */
import { fixRequestText } from '../../src/pro-tester/domain/fix-request.js';
import { formatReportReceipt } from '../../src/pro-tester/reporting/receipt.js';
import { clusterFindings } from '../../src/pro-tester/reporting/cluster.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { syncPhase } from '../../src/pro-tester/domain/run.js';
import type { Run } from '../../src/pro-tester/domain/types.js';

const run: Run = createRun('基准', { repo: '/tmp', paths: [], targets: [] });
run.evidence = Array.from({ length: 200 }, (_, i) => ({ id: `ev_${i}`, command: `cmd ${i}`, output: `out ${i}`, at: 1, source: 'probe' }));
run.findings = Array.from({ length: 60 }, (_, i) => ({
  id: `f_${i}`, title: `发现 ${i}`, kind: 'bug' as const, severity: 'major' as const, area: 'a', where: `src/a.ts:${i}`,
  evidenceLevel: 'verified' as const, repro: [], cause: 'c', evidenceIds: [`ev_${i}`, `ev_${i + 1}`], source: 'probe', at: 1,
}));
run.tasks = Array.from({ length: 110 }, (_, i) => ({ id: `t_${i}`, label: `方向 ${i}`, area: 'a', prompt: '', state: 'done' as const, provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: [], evidenceIds: [], commandsRun: 1 }));
run.checklist = { results: Object.fromEntries(run.findings.slice(0, 40).map((f) => [f.id, { status: 'obsolete' as const, at: 1, note: '场景已变', evidenceIds: ['ev_1', 'ev_2', 'ev_3'] }])), checkedAt: 1 };
syncPhase(run);

const time = (fn: () => void, rounds: number): number => { fn(); const t0 = process.hrtime.bigint(); for (let i = 0; i < rounds; i += 1) fn(); return Number(process.hrtime.bigint() - t0) / 1e6 / rounds; };
console.log(`fixRequestText（60 条发现 / 40 条场景已变 / 200 条证据）：${time(() => { fixRequestText(run); }, 50).toFixed(2)} ms/次`);
console.log(`clusterFindings（60 条发现 / 110 个任务）：${time(() => { clusterFindings(run); }, 50).toFixed(2)} ms/次`);
console.log(`formatReportReceipt（同规模）：${time(() => { formatReportReceipt(run, { path: 'x.md', replaced: false, bytes: 1, unchanged: true }); }, 50).toFixed(2)} ms/次`);
