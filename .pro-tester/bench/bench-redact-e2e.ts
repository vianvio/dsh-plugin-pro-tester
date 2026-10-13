/** 端到端：一条"词字符长串"的证据在**归档**与**出报告**两条真实路径上的代价（走真函数，不推算）。 */
import { createRun, recordEvidence } from '../../src/pro-tester/persistence/mutations.js';
import { renderReport } from '../../src/pro-tester/reporting/markdown.js';
import type { Run } from '../../src/pro-tester/domain/types.js';

const hex = (n: number): string => '0123456789abcdef'.repeat(Math.ceil(n / 16)).slice(0, n);

// 1) 归档一条证据（recordEvidence → redactSecrets）
const run = createRun('基准', { repo: '/tmp', paths: [], targets: [] });
for (const [label, output] of [['普通日志 8000 字符', 'npm test\n  12 passing\n'.repeat(500).slice(0, 8000)], ['十六进制长串 8000 字符', hex(8000)]] as const) {
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 5; i += 1) recordEvidence(run, { command: `cat blob-${i}`, output, source: 'probe' });
  console.log(`归档 5 条【${label}】：${(Number(process.hrtime.bigint() - t0) / 1e6 / 5).toFixed(2)} ms/条`);
}

// 2) 出报告（renderReport 里每条证据要被抹 1~2 遍）
function mkRun(outputOf: (i: number) => string, n: number): Run {
  const r = createRun('基准', { repo: '/tmp', paths: [], targets: [] });
  r.evidence = Array.from({ length: n }, (_, i) => ({ id: `ev_${i}`, command: `cat blob-${i}`, output: outputOf(i), at: 1, source: 'probe' }));
  r.findings = Array.from({ length: 20 }, (_, i) => ({
    id: `f_${i}`, title: `发现 ${i}`, kind: 'bug' as const, severity: 'major' as const, area: 'a', evidenceLevel: 'verified' as const,
    repro: [], cause: 'c', evidenceIds: [r.evidence[i]!.id], source: 'probe', at: 1,
  }));
  return r;
}
for (const [label, outputOf] of [
  ['普通日志', () => 'npm test\n  12 passing\n'.repeat(500).slice(0, 8000)],
  ['十六进制长串', () => hex(8000)],
] as const) {
  const r = mkRun(outputOf, 200);
  const t0 = process.hrtime.bigint();
  renderReport(r, { generatedAt: 1 });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`renderReport（200 条证据 × 8000 字符，${label}）：${ms.toFixed(0)} ms/次（tester_report 一次要渲染 2 次）`);
}
