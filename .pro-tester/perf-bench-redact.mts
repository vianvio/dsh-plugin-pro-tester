/** 新文件 domain/redact.ts 在证据/报告路径上的成本（每次归档、每次 load、每次渲染都跑）。 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';
import { redactSecrets } from '../src/pro-tester/domain/redact.js';
const run = normalizeRun(JSON.parse(readFileSync(join(homedir(), '.agent-mesh', 'pro-tester', 'runs', 'session-ba5df849-7499-49f6-8959-a3bc649124bb.json'))));
const text = run.evidence.map((e) => e.output).join('\n');
const time = (fn: () => void, rounds = 5): number => { fn(); const t0 = performance.now(); for (let i = 0; i < rounds; i += 1) fn(); return (performance.now() - t0) / rounds; };
console.log(`证据文本 ${(text.length / 1024).toFixed(0)}KB`);
console.log(`redactSecrets 全量一次 ${time(() => void redactSecrets(text)).toFixed(2)} ms（吞吐 ${(text.length / 1024 / (time(() => void redactSecrets(text)) / 1000) / 1024).toFixed(1)} MB/s）`);
console.log(`normalizeRun 整份一次 ${time(() => void normalizeRun(JSON.parse(readFileSync(join(homedir(), '.agent-mesh', 'pro-tester', 'runs', 'session-ba5df849-7499-49f6-8959-a3bc649124bb.json')))), 3).toFixed(1)} ms`);
