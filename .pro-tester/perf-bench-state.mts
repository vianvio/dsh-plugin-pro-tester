/**
 * `pro-tester/state` 每次轮询的宿主成本：`snapshot()`（JSON 深拷贝）+ 过 RPC 的 JSON 序列化。
 * 用真实 run 文件量（最大的那份 1.2MB）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.ts';
import { snapshot } from '../src/pro-tester/persistence/run-store.ts';

const dir = join(homedir(), '.agent-mesh', 'pro-tester', 'runs');
const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
const picked: { name: string; run: ReturnType<typeof normalizeRun>; bytes: number }[] = [];
for (const name of files) {
  const path = join(dir, name);
  if (statSync(path).size < 100_000) continue;
  try {
    const run = normalizeRun(JSON.parse(readFileSync(path)));
    picked.push({ name, run, bytes: statSync(path).size });
  } catch { /* 跳过读不了的 */ }
}

const time = (fn: () => void, rounds = 5): number => {
  fn();
  const t0 = performance.now();
  for (let i = 0; i < rounds; i += 1) fn();
  return (performance.now() - t0) / rounds;
};

console.log('run\t证据\t证据输出字符\t状态负载\tsnapshot深拷贝\tRPC序列化\t客户端JSON.parse\t去掉output后负载');
for (const { name, run } of picked) {
  const outputChars = run.evidence.reduce((sum, item) => sum + item.output.length, 0);
  const cloned = snapshot(run)!;
  const payload = JSON.stringify(cloned);
  const snapMs = time(() => void snapshot(run)!);
  const serMs = time(() => void JSON.stringify(snapshot(run)!).length);
  const parseMs = time(() => void JSON.parse(payload));
  const slim = JSON.stringify({ ...cloned, evidence: cloned.evidence.map((item) => ({ ...item, output: '' })) });
  console.log([
    name.slice(0, 26), run.evidence.length, outputChars,
    `${(payload.length / 1024).toFixed(0)}KB`, `${snapMs.toFixed(2)}ms`, `${serMs.toFixed(2)}ms`, `${parseMs.toFixed(2)}ms`,
    `${(slim.length / 1024).toFixed(0)}KB`,
  ].join('\t'));
}
