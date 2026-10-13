/** 两种写法各跑一遍：现行那条 key 规则 vs 把量词限长（语义不变、不再每个起点重扫到底）。 */
import { redactSecrets as current } from '../../src/pro-tester/domain/redact.js';

/** 候选改法：只把两侧的 `[\w-]*` 限长（键名在真实语料里远短于 64）。 */
function candidate(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer <redacted>')
    .replace(/([\w-]{0,64}(?:password|passwd|api[-_]?key|authorization|credential|token|secret)[\w-]{0,64}"?[ \t]*[:=][ \t]*"?)([^"\s,}]{4,})/gi, '$1<redacted>')
    .replace(/\bendpoint_[A-Za-z0-9._-]{8,}\b/g, 'endpoint_<redacted>')
    .replace(/(sup_[a-z0-9]{6,32})/g, (match) => match)
    .replace(/(dsh-auth-[A-Za-z0-9]+=[^\s;]+)/g, 'dsh-auth-<redacted>');
}

const CORPUS = [
  'curl -H "Authorization: Bearer sk-live-abcdefgh12345678" https://api.example.com/v1/items',
  '{"errorCode":"InvalidAPIKey","errorMessage":"Invalid API-key provided.","requestId":"abc"}',
  'X-API-Key: 9f8e7d6c5b4a39281706f5e4d3c2b1a0',
  'x-api-key=AKIAIOSFODNN7EXAMPLE',
  'api_key: 3f9a2b7c1d4e5f60',
  'APIKEY=deadbeefcafebabe',
  'access_token: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
  'authorization=Basic dXNlcjpwYXNzd29yZA==',
  'password="hunter2hunter2" ; secret: s3cr3t-v4lue',
  'credential: 0123456789abcdef',
  'ALIYUN_IQS_API_KEY=sk-1234567890abcdef (从环境变量读)',
  'endpoint_abcdefgh12345678 指向内网网关',
  'dsh-auth-user=someone; dsh-auth-token=abcdef123456',
  'sup_abc123def456 是公开的供给 id，留着好对账',
  '普通一行：跑了 12 条测试，全过。',
  '空输出',
];
let same = 0;
for (const text of CORPUS) if (current(text) === candidate(text)) same += 1;
console.log(`语料一致性：${same}/${CORPUS.length} 条输出逐字相同${same === CORPUS.length ? '' : '（不一致的：' + CORPUS.filter((t) => current(t) !== candidate(t)).join(' | ') + '）'}`);

const time = (fn: (s: string) => string, text: string, rounds = 3): number => { fn(text); const t0 = process.hrtime.bigint(); for (let i = 0; i < rounds; i += 1) fn(text); return Number(process.hrtime.bigint() - t0) / 1e6 / rounds; };
for (const n of [8000, 16000]) {
  const text = 'a'.repeat(n);
  console.log(`长串 n=${n}：现行 ${time(current, text).toFixed(1)} ms → 候选 ${time(candidate, text, 20).toFixed(2)} ms`);
}
const hex = '0123456789abcdef'.repeat(500);
console.log(`十六进制 8000 字符：现行 ${time(current, hex).toFixed(1)} ms → 候选 ${time(candidate, hex, 20).toFixed(2)} ms`);
