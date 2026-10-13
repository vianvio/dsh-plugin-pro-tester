/**
 * 宿主启动时的遗留清理（`host/install.ts:47-59`）：一个 run 文件一次 await，串行。
 * 在真实 45 份 run 文件的副本上量串行 vs 并发。
 */
import { cpSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/pro-tester/persistence/run-store.ts';
import { settleOrphans } from '../src/pro-tester/persistence/mutations.ts';

const src = join(homedir(), '.agent-mesh', 'pro-tester', 'runs');
const copy = (): { dir: string; paths: string[] } => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-runs-'));
  cpSync(src, dir, { recursive: true });
  const paths = readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => join(dir, name));
  return { dir, paths };
};

const serial = async (paths: string[]): Promise<number> => {
  let cleaned = 0;
  for (const path of paths) cleaned += await new RunStore(path).cleanLeftovers((run) => settleOrphans(run));
  return cleaned;
};
const parallel = async (paths: string[]): Promise<number> => {
  const results = await Promise.all(paths.map((path) => new RunStore(path).cleanLeftovers((run) => settleOrphans(run))));
  return results.reduce((sum, n) => sum + n, 0);
};

const A = copy();
const B = copy();
const totalBytes = A.paths.reduce((sum, path) => sum + statSync(path).size, 0);
console.log(`run 文件 ${A.paths.length} 份 / ${(totalBytes / 1024 / 1024).toFixed(1)} MB（含旁路 .jsonl）`);

let t0 = performance.now();
const serialCleaned = await serial(A.paths);
const serialMs = performance.now() - t0;
t0 = performance.now();
const parallelCleaned = await parallel(B.paths);
const parallelMs = performance.now() - t0;
console.log(`串行（现状 install.ts:47-59） ${serialMs.toFixed(1)} ms，清理 ${serialCleaned} 条`);
console.log(`Promise.all（并发）        ${parallelMs.toFixed(1)} ms，清理 ${parallelCleaned} 条`);
console.log(`差距 ${(serialMs / parallelMs).toFixed(1)}×`);
rmSync(A.dir, { recursive: true, force: true });
rmSync(B.dir, { recursive: true, force: true });
