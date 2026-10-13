/** 量级：redactSecrets 在"一长串词字符（[A-Za-z0-9_-]，中间没有 : = \"）"上的增长曲线。 */
import { redactSecrets } from '../../src/pro-tester/domain/redact.js';

const time = (fn: () => void, rounds: number): number => {
  fn();
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < rounds; i += 1) fn();
  return Number(process.hrtime.bigint() - t0) / 1e6 / rounds;
};

console.log('输入 = "a" × n（单条证据输出的上限是 MAX_OUTPUT_CHARS = 8000）');
let prev: { n: number; ms: number } | undefined;
for (const n of [1000, 2000, 4000, 8000, 16000]) {
  const text = 'a'.repeat(n);
  const ms = time(() => { redactSecrets(text); }, n >= 8000 ? 3 : 20);
  const ratio = prev ? (ms / prev.ms).toFixed(2) : '-';
  console.log(`  n=${String(n).padStart(5)}  ${ms.toFixed(2)} ms   比上一档 ×${ratio}（线性应为 ×2，平方应为 ×4）`);
  prev = { n, ms };
}

console.log('\n输入 = 十六进制摘要（真实的词字符长串，仍无 : =）');
for (const n of [1000, 2000, 4000, 8000]) {
  const text = '0123456789abcdef'.repeat(Math.ceil(n / 16)).slice(0, n);
  console.log(`  n=${String(n).padStart(5)}  ${time(() => { redactSecrets(text); }, 5).toFixed(2)} ms`);
}
