/** 真实文件上量一次 load(true)（tester_status 每次都走这条：快照重放 + 证据重抹）。 */
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
for (const path of files) {
  const store = new RunStore(path, { log: () => {} });
  const t0 = process.hrtime.bigint();
  const run = await store.load(true);
  const first = Number(process.hrtime.bigint() - t0) / 1e6;
  const t1 = process.hrtime.bigint();
  await store.load(true);
  const again = Number(process.hrtime.bigint() - t1) / 1e6;
  console.log(`${path.split('/').pop()}: 文件 ${(readFileSync(path).length / 1024).toFixed(0)}KB，证据 ${run?.evidence.length ?? 0} 条 / 发现 ${run?.findings.length ?? 0} 条 / 任务 ${run?.tasks.length ?? 0} 个 → load(true) ${first.toFixed(0)} ms（再读一次 ${again.toFixed(0)} ms）`);
}
