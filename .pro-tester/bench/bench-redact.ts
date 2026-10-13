/** 基准：redactSecrets 的吞吐（证据输出会原样过它，最多 200 条 × 8000 字符 = 1.6M 字符/次渲染）。 */
import { redactSecrets } from '../../src/pro-tester/domain/redact.js';

const samples: Record<string, string> = {
  '普通日志（8000 字符）': 'npm test\n  12 passing (30ms)\n'.repeat(280).slice(0, 8000),
  'base64/压缩产物（8000 字符，全是词字符）': Array.from({ length: 8000 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[Math.floor(Math.random() * 64)]).join(''),
  '一段没有冒号的词字符长串（最坏回退形状）': 'a'.repeat(8000),
  '带 token 的 curl -H（8000 字符）': `curl -H "Authorization: Bearer sk-abcdefghijklmnop" https://api.example.com/v1/x\n${'ok\n'.repeat(2600)}`.slice(0, 8000),
};
for (const [label, text] of Object.entries(samples)) {
  let out = '';
  const t0 = process.hrtime.bigint();
  const rounds = 50;
  for (let i = 0; i < rounds; i += 1) out = redactSecrets(text);
  const per = Number(process.hrtime.bigint() - t0) / 1e6 / rounds;
  console.log(`${label}: ${per.toFixed(3)} ms/次（1.6M 字符的报告 ≈ ${(per * 200).toFixed(0)} ms）  末次长度 ${out.length}`);
}
