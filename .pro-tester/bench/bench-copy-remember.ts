/** 面板「复制报告」反复点：文件不重写，但落点那条 run 写入会不会每次都发生？ */
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { createRun, markReported } from '../../src/pro-tester/persistence/mutations.js';
import { saveReport } from '../../src/pro-tester/reporting/receipt.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';
import { mkdtempSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'bench-copy-'));
const store = new RunStore(join(dir, 'run.json'), { log: () => {} });
const run = createRun('复制报告', { repo: dir, paths: [], targets: [] });
run.findings = Array.from({ length: 40 }, (_, i) => ({ id: `f_${i}`, title: `发现 ${i}`, kind: 'bug' as const, severity: 'major' as const, area: 'a', evidenceLevel: 'static' as const, repro: [], cause: 'c'.repeat(300), evidenceIds: [], source: 'p', at: 1 }));
store.set(run);
const markdown = '# 报告\n' + 'x'.repeat(5000);

const size = () => (existsSync(`${join(dir, 'run.json')}.delta.jsonl`) ? statSync(`${join(dir, 'run.json')}.delta.jsonl`).size : 0);
console.log(`起点：delta 文件 ${size()} 字节，store.revision=${store.revision}，盘上写盘次数=${store.writes}`);
for (let i = 1; i <= 3; i += 1) {
  const before = size();
  const wrote = store.writes;
  const outcome = await saveReport(
    { reportFile: reportFileIo, remember: async (path) => { await store.mutate((current) => markReported(current, path, false)); } },
    store.current()!, markdown, dir,
  );
  console.log(`第 ${i} 次点「复制报告」：报告 unchanged=${outcome.unchanged}，delta 增长 ${size() - before} 字节，盘上写盘 +${store.writes - wrote}，store.revision=${store.revision}`);
}
