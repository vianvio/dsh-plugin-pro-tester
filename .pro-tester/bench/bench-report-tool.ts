/** 基准：tester_report 一次调用到底读几次 / 渲染几次 / 写几次（贴着 MAX_EVIDENCE × MAX_OUTPUT_CHARS 的上限）。 */
import { goodTesterTools } from '../../src/pro-tester/tools/index.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';
import { execCtx } from '../../test/helpers/exec-ctx.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';

const calls: string[] = [];
const bytes: number[] = [];
let rendered = 0;
const io = {
  read: async (input: Parameters<typeof reportFileIo.read>[0]) => { calls.push('read'); return reportFileIo.read(input); },
  write: async (input: Parameters<typeof reportFileIo.write>[0]) => {
    calls.push('write'); bytes.push(Buffer.byteLength(input.markdown, 'utf8')); rendered += 1;
    return reportFileIo.write(input);
  },
};

const repo = mkdtempSync(join(tmpdir(), 'bench-report-'));
const store = new RunStore(join(repo, 'run.json'));
const run = createRun('基准报告', { repo, paths: [], targets: [] });
run.evidence = Array.from({ length: 200 }, (_, i) => ({
  id: `ev_${i}`, command: `node --test case-${i}.test.mjs`, exitCode: 1,
  output: `output line ${i}\n`.repeat(400), at: 1700000000000 + i, source: 'probe',
}));
run.findings = Array.from({ length: 69 }, (_, i) => ({
  id: `f_${i}`, title: `第 ${i} 条发现`, kind: 'bug', severity: 'major', area: 'a', where: `src/a.ts:${i}`,
  evidenceLevel: 'verified', repro: ['r1', 'r2'], cause: 'c'.repeat(200), fix: 'f'.repeat(200), test: 't'.repeat(120),
  evidenceIds: [run.evidence[i % 200]!.id], source: 'probe', at: 1,
}));
run.tasks = Array.from({ length: 104 }, (_, i) => ({ id: `t_${i}`, label: `方向 ${i}`, area: 'a', prompt: 'p'.repeat(2000), state: 'done' as const, provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: [], evidenceIds: [], commandsRun: 1 }));
run.events = Array.from({ length: 300 }, (_, i) => ({ at: 1700000000000 + i, phase: 'dispatch' as const, type: 'note', message: `事件 ${i}` }));
store.set(run);

const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: async () => '', reportFile: io, log: () => {} }).map((tool) => [tool.name, tool]));
const t0 = process.hrtime.bigint();
const receipt = String(await tools.get('tester_report')!.execute({}, execCtx()));
const ms1 = Number(process.hrtime.bigint() - t0) / 1e6;
console.log(`第 1 次 tester_report：${ms1.toFixed(0)} ms，IO=${calls.join(',')}，写盘字节=[${bytes.join(', ')}]`);
calls.length = 0; bytes.length = 0;
const t1 = process.hrtime.bigint();
await tools.get('tester_report')!.execute({}, execCtx());
console.log(`第 2 次（内容没变）：${(Number(process.hrtime.bigint() - t1) / 1e6).toFixed(0)} ms，IO=${calls.join(',')}，写盘字节=[${bytes.join(', ')}]`);
console.log(`回执长度 ${receipt.length} 字（回去的是路径，不是报告）`);
