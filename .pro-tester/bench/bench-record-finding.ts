/** 基准：recordFinding 在既有 n 条发现 / m 条证据时的单次代价（看是否 O(n+m) 线性扫描）。 */
import { createRun, recordEvidence, recordFinding } from '../../src/pro-tester/persistence/mutations.js';

function fill(run: ReturnType<typeof createRun>, n: number, m: number) {
  for (let i = 0; i < m; i += 1) recordEvidence(run, { command: `echo ${i}`, output: `out ${i}`, source: 'bench' });
  for (let i = 0; i < n; i += 1) {
    recordFinding(run, { title: `t${i}`, kind: 'bug', severity: 'minor', area: 'a', cause: `c${i}`, source: 'bench', evidenceIds: run.evidence.slice(0, 5).map((e) => e.id) });
  }
  return run;
}

for (const n of [200, 400, 800, 1600]) {
  const run = fill(createRun('bench', { repo: '/tmp', paths: [], targets: [] }), n, 200);
  const evIds = run.evidence.slice(0, 5).map((e) => e.id);
  const t0 = process.hrtime.bigint();
  const rounds = 200;
  for (let i = 0; i < rounds; i += 1) {
    recordFinding(run, { title: `new-${n}-${i}`, kind: 'bug', severity: 'minor', area: 'a', cause: 'c', source: 'bench', evidenceIds: evIds });
  }
  const t1 = process.hrtime.bigint();
  console.log(`findings=${n} evidence=${run.evidence.length}  每次 recordFinding 平均 ${(Number(t1 - t0) / 1e6 / rounds).toFixed(3)} ms`);
}
