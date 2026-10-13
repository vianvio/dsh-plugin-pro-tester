/** 定位：5 条规则里哪一条是平方级的那一条（逐条计时）。 */
const RULES: [string, RegExp, string | ((m: string) => string)][] = [
  ['Bearer', /\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer <redacted>'],
  ['key 名兜底', /([\w-]*(?:password|passwd|api[-_]?key|authorization|credential|token|secret)[\w-]*"?[ \t]*[:=][ \t]*"?)([^"\s,}]{4,})/gi, '$1<redacted>'],
  ['endpoint_', /\bendpoint_[A-Za-z0-9._-]{8,}\b/g, 'endpoint_<redacted>'],
  ['sup_（恒等替换）', /(sup_[a-z0-9]{6,32})/g, (m: string) => m],
  ['dsh-auth-', /(dsh-auth-[A-Za-z0-9]+=[^\s;]+)/g, 'dsh-auth-<redacted>'],
];
const text = 'a'.repeat(8000);
for (const [label, re, rep] of RULES) {
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 5; i += 1) text.replace(re, rep as string);
  console.log(`  ${label.padEnd(18)} ${(Number(process.hrtime.bigint() - t0) / 1e6 / 5).toFixed(2)} ms/次`);
}
