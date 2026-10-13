/** load(true) 的钱花在哪：读+parse / normalizeRun（证据重抹）/ 旁路回填。 */
import { readFileSync } from 'node:fs';
import { normalizeRun } from '../../src/pro-tester/persistence/normalize.js';
import { redactSecrets } from '../../src/pro-tester/domain/redact.js';

const path = process.argv[2]!;
const ms = (fn: () => void, rounds = 3): number => { fn(); const t0 = process.hrtime.bigint(); for (let i = 0; i < rounds; i += 1) fn(); return Number(process.hrtime.bigint() - t0) / 1e6 / rounds; };

const text = readFileSync(path, 'utf8');
console.log(`文件 ${(text.length / 1024).toFixed(0)}KB`);
console.log(`  readFileSync + JSON.parse：${ms(() => { JSON.parse(readFileSync(path, 'utf8')); }).toFixed(1)} ms`);
const raw = JSON.parse(text) as Record<string, unknown>;
console.log(`  normalizeRun（含 200 条证据重抹）：${ms(() => { normalizeRun(raw); }).toFixed(1)} ms`);
const evidence = (raw.evidence ?? []) as { command: string; output: string }[];
const total = evidence.reduce((sum, item) => sum + item.output.length + item.command.length, 0);
console.log(`  单看抹除（${evidence.length} 条证据共 ${total} 字符）：${ms(() => { for (const item of evidence) { redactSecrets(item.output); redactSecrets(item.command); } }).toFixed(1)} ms`);
console.log(`  最长一条输出 ${Math.max(...evidence.map((item) => item.output.length))} 字符`);
