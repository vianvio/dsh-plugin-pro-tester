/** 深拷贝写法对比（Node v24.16.0）：真实 1.2MB run 上 snapshot() vs structuredClone。 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';
import { snapshot } from '../src/pro-tester/persistence/run-store.js';
const run = normalizeRun(JSON.parse(readFileSync(join(homedir(), '.agent-mesh', 'pro-tester', 'runs', 'session-ba5df849-7499-49f6-8959-a3bc649124bb.json'))));
const time = (fn: () => void, rounds = 10): number => { fn(); const t0 = performance.now(); for (let i = 0; i < rounds; i += 1) fn(); return (performance.now() - t0) / rounds; };
console.log('run 负载', (JSON.stringify(run).length / 1024).toFixed(0), 'KB', '| node', process.version);
console.log('JSON.parse(JSON.stringify)  ', time(() => void snapshot(run)!).toFixed(2), 'ms/次');
console.log('structuredClone            ', time(() => structuredClone(run)).toFixed(2), 'ms/次');
const slim = { ...run, tasks: run.tasks.map((t) => ({ ...t, prompt: '' })) };
console.log('不拷贝（原对象直接用）      ', time(() => void run.id).toFixed(4), 'ms/次');
console.log('无 prompt 的 JSON 往返      ', time(() => void JSON.parse(JSON.stringify(slim))).toFixed(2), 'ms/次');
