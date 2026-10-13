/** 状态负载的字节构成：哪些字段占了这 1.2MB。 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.ts';
import { snapshot } from '../src/pro-tester/persistence/run-store.ts';

const path = join(homedir(), '.agent-mesh', 'pro-tester', 'runs', 'session-ba5df849-7499-49f6-8959-a3bc649124bb.json');
const run = normalizeRun(JSON.parse(readFileSync(path)));

const bytes = (value: unknown): number => JSON.stringify(value)?.length ?? 0;
const total = bytes(snapshot(run));
const parts: [string, number][] = [
  ['全部', total],
  ['findings', bytes(run.findings)],
  ['findings[].case.code', bytes(run.findings.map((f) => f.case?.code ?? ''))],
  ['tasks', bytes(run.tasks)],
  ['tasks[].prompt', bytes(run.tasks.map((t) => t.prompt ?? ''))],
  ['evidence', bytes(run.evidence)],
  ['evidence[].output', bytes(run.evidence.map((e) => e.output))],
  ['evidence[].command', bytes(run.evidence.map((e) => e.command))],
  ['events', bytes(run.events)],
  ['plan', bytes(run.plan)],
  ['checklist', bytes(run.checklist ?? null)],
];
for (const [label, size] of parts) console.log(`${label.padEnd(24)} ${(size / 1024).toFixed(0).padStart(6)} KB  ${((size / total) * 100).toFixed(1)}%`);

const slim = { ...run, tasks: run.tasks.map((task) => ({ ...task, prompt: '' })) };
console.log(`\n去掉 tasks[].prompt 之后的状态负载：${(bytes(snapshot(slim)) / 1024).toFixed(0)} KB（原 ${(total / 1024).toFixed(0)} KB）`);
console.log(`其中 tasks[].prompt 总字符数：${run.tasks.reduce((sum, task) => sum + (task.prompt?.length ?? 0), 0)}`);

const time = (fn: () => void, rounds = 5): number => { fn(); const t0 = performance.now(); for (let i = 0; i < rounds; i += 1) fn(); return (performance.now() - t0) / rounds; };
console.log(`\nsnapshot(全量)  ${time(() => void snapshot(run)!).toFixed(2)} ms / 轮`);
console.log(`snapshot(无 prompt) ${time(() => void snapshot(slim)!).toFixed(2)} ms / 轮`);
