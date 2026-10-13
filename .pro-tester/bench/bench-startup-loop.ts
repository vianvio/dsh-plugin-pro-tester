/** 宿主启动时那段清理：对每一个 run 文件串行 load（install.ts:50-62 的循环）。 */
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const dir = join(homedir(), '.agent-mesh', 'pro-tester', 'runs');
const paths = readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => join(dir, name));
console.log(`盘上有 ${paths.length} 个 run 文件`);
const t0 = process.hrtime.bigint();
for (const path of paths) {
  try { await new RunStore(path, { log: () => {} }).load(true); } catch { /* 坏文件与真实清理一样被跳过 */ }
}
const seq = Number(process.hrtime.bigint() - t0) / 1e6;
console.log(`串行（就是 install.ts 的写法）：${seq.toFixed(0)} ms`);

const stores = paths.map((path) => new RunStore(path, { log: () => {} }));
const t1 = process.hrtime.bigint();
await Promise.all(stores.map((store) => store.load(true).catch(() => null)));
const par = Number(process.hrtime.bigint() - t1) / 1e6;
console.log(`并发（只是对照，不是建议照抄）：${par.toFixed(0)} ms`);
