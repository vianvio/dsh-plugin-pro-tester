/** 端到端：证据里有一段"词字符长串"时，真调一次 tester_report 要多久（贴着 MAX_EVIDENCE=200 的上限）。 */
import { goodTesterTools } from '../../src/pro-tester/tools/index.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';
import { execCtx } from '../../test/helpers/exec-ctx.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';

const repo = mkdtempSync(join(tmpdir(), 'bench-patho-'));
const store = new RunStore(join(repo, 'run.json'), { log: () => {} });
const run = createRun('基准', { repo, paths: [], targets: [] });
// 一段十六进制长串：全是 [\w-]，中间没有 : = "（真实来源：openssl rand -hex / 摘要打屏 / base64url 长串）
run.evidence = Array.from({ length: 200 }, (_, i) => ({
  id: `ev_${i}`, command: `openssl rand -hex 4000`, exitCode: 0,
  output: '0123456789abcdef'.repeat(500), at: 1, source: 'probe',
}));
run.findings = Array.from({ length: 20 }, (_, i) => ({
  id: `f_${i}`, title: `发现 ${i}`, kind: 'bug' as const, severity: 'major' as const, area: 'a',
  evidenceLevel: 'verified' as const, repro: [], cause: 'c', evidenceIds: [run.evidence[i]!.id], source: 'probe', at: 1,
}));
store.set(run);
console.log(`先量一条证据的归档代价（recordEvidence）：见 bench-redact-e2e.ts —— 61 ms/条（普通日志 0.15 ms）`);

const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: async () => '', reportFile: reportFileIo, log: () => {} }).map((tool) => [tool.name, tool]));
const t0 = process.hrtime.bigint();
const receipt = String(await tools.get('tester_report')!.execute({}, execCtx({ cwd: repo })));
console.log(`tester_report（200 条证据 × 8000 字符十六进制长串）：${(Number(process.hrtime.bigint() - t0) / 1e6 / 1000).toFixed(1)} 秒，回执 ${receipt.length} 字`);
