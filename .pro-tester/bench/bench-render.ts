/** 基准：renderReport 与 diffRun 在真实规模上的代价（报告 ~82KB 的说法来自 domain/report-file.ts 注释）。 */
import { renderReport } from '../../src/pro-tester/reporting/markdown.js';
import { diffRun, cacheRun } from '../../src/pro-tester/persistence/run-delta.js';
import type { Evidence, Finding, Run, Task } from '../../src/pro-tester/domain/types.js';

function mkRun(tasks: number, findings: number, evidence: number, events: number, outChars: number): Run {
  const ev: Evidence[] = Array.from({ length: evidence }, (_, i) => ({
    id: `ev_${i}`, command: `node --import tsx test/case-${i}.test.ts`, cwd: '/repo', exitCode: 1,
    output: `line of output ${i}\n`.repeat(Math.ceil(outChars / 20)), at: 1700000000000 + i, source: 'probe',
  }));
  const fs: Finding[] = Array.from({ length: findings }, (_, i) => ({
    id: `f_${i}`, title: `第 ${i} 条：某个路径上的判据分叉了`, kind: 'bug', severity: 'major', area: 'persistence',
    where: `src/pro-tester/persistence/mutations.ts:${100 + i}`, evidenceLevel: 'verified',
    repro: ['跑 node --test', '看输出'], expected: '期望值', observed: '实际值',
    cause: '根因：mutations.ts:114 那句线性查找在每条发现上都扫一遍证据数组。'.repeat(2),
    fix: '换成 Map 索引。'.repeat(3), test: '造 1e4 条证据计时。'.repeat(2),
    case: { code: `test('x', () => { assert.equal(${i}, ${i}); });\n`.repeat(3), target: `.pro-tester/f_${i}.test.mjs`, command: `node --test .pro-tester/f_${i}.test.mjs` },
    evidenceIds: [ev[i % evidence]!.id, ev[(i + 1) % evidence]!.id, ev[(i + 2) % evidence]!.id],
    source: 'probe-1', at: 1700000000000 + i,
  }));
  const ts: Task[] = Array.from({ length: tasks }, (_, i) => ({
    id: `t_${i}`, label: `方向 ${i}`, area: 'persistence', prompt: '很长的探针提示词'.repeat(50), state: 'done',
    provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: [], evidenceIds: [], commandsRun: 3, summary: `摘要 ${i}`,
  }));
  return {
    id: 'r_bench', title: '基准 run', phase: 'done', createdAt: 1, updatedAt: 2,
    scope: { repo: '/repo', paths: [], targets: [] },
    tasks: ts, findings: fs, evidence: ev,
    events: Array.from({ length: events }, (_, i) => ({ at: 1700000000000 + i, phase: 'dispatch' as const, type: 'note', message: `事件 ${i}` })),
    plan: { unit: [], e2e: [] },
  };
}

const time = (fn: () => void, rounds: number): number => {
  fn();
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < rounds; i += 1) fn();
  return Number(process.hrtime.bigint() - t0) / 1e6 / rounds;
};

const base = mkRun(104, 69, 200, 300, 1000);
console.log(`规模 tasks=${base.tasks.length} findings=${base.findings.length} evidence=${base.evidence.length} events=${base.events.length}`);
for (const [label, run] of [['每条输出 1KB（报告约 200KB）', base], ['每条输出 8KB（贴着 MAX_OUTPUT_CHARS 的上限）', mkRun(104, 69, 200, 300, 8000)]] as const) {
  const md = renderReport(run, { generatedAt: 1 });
  console.log(`${label}：报告 ${(Buffer.byteLength(md) / 1024).toFixed(0)}KB，renderReport 平均 ${time(() => { renderReport(run, { generatedAt: 1 }); }, 5).toFixed(1)} ms/次`);
}
const small = mkRun(10, 5, 5, 20, 200);
console.log(`小规模 tasks=10 findings=5 evidence=5：报告 ${(Buffer.byteLength(renderReport(small)).valueOf() / 1024).toFixed(1)}KB，renderReport 平均 ${time(() => { renderReport(small); }, 50).toFixed(3)} ms/次`);

// diffRun：每次 mutate 都要算一遍（run-journal.persist → diffRun）
for (const run of [small, base]) {
  const caches = cacheRun(run);
  console.log(`diffRun（tasks=${run.tasks.length} findings=${run.findings.length} evidence=${run.evidence.length} events=${run.events.length}）：${time(() => { diffRun(caches, run, 2); }, 20).toFixed(3)} ms/次`);
}
