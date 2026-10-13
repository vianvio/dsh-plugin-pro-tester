/** 真实 run 文件的形状 + `snapshot()`（JSON 深拷贝）与面板重算成本。 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.ts';
import { snapshot } from '../src/pro-tester/persistence/run-store.ts';
import { checkItemOf, checklistStats, fixedChecks, verifyTargets } from '../src/pro-tester/domain/checklist.ts';
import { scorecard, compareFindings } from '../src/pro-tester/domain/finding.ts';
import { directionOf } from '../src/pro-tester/domain/run.ts';
import { renderReport } from '../src/pro-tester/reporting/markdown.ts';

const dir = join(homedir(), '.agent-mesh', 'pro-tester', 'runs');
const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
const rows: string[] = [];
for (const name of files) {
  const path = join(dir, name);
  const bytes = statSync(path).size;
  if (bytes < 2000) continue;
  let run;
  try { run = normalizeRun(JSON.parse(readFileSync(path))); } catch { continue; }
  const payload = JSON.stringify(run).length;
  snapshot(run); // 预热
  let t0 = performance.now();
  for (let i = 0; i < 5; i += 1) snapshot(run);
  const snapMs = (performance.now() - t0) / 5;
  const render = () => {
    const items = [...run.findings].sort(compareFindings).map((f) => ({ ...checkItemOf(run, f), direction: directionOf(run, f.source) }));
    const stats = checklistStats(run);
    const targets = verifyTargets(run);
    const fixed = fixedChecks(run);
    return items.length + stats.total + targets.length + fixed.length + scorecard(run).total;
  };
  render();
  t0 = performance.now();
  for (let i = 0; i < 5; i += 1) render();
  const renderMs = (performance.now() - t0) / 5;
  let reportMs = 0;
  try { renderReport(run); t0 = performance.now(); for (let i = 0; i < 3; i += 1) renderReport(run); reportMs = (performance.now() - t0) / 3; } catch { reportMs = -1; }
  rows.push([name.slice(0, 28), `${run.findings.length}`, `${run.tasks.length}`, `${run.evidence.length}`, `${run.events.length}`, `${(payload / 1024).toFixed(0)}KB`, `${snapMs.toFixed(2)}ms`, `${renderMs.toFixed(2)}ms`, `${reportMs.toFixed(1)}ms`].join('\t'));
}
console.log(['run', '发现', '任务', '证据', '事件', 'JSON', 'snapshot', '面板一次渲染', 'renderReport'].join('\t'));
console.log(rows.join('\n'));
