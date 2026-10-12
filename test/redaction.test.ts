/**
 * 脱敏**只有一套规则**：`domain/redact.ts`（插件侧）与 vendored `utils/diag.ts`（上游侧）逐字同行为。
 *
 * 为什么要这一条：规则抄成两份就一定会漂——上游收紧一条、"下回顺手补个变形"改一份，另一份继续漏。
 * 泄漏的出口是**交付物**（`run.evidence` 与导出的 Markdown），漂了不会报错，只会安静地把 token 发出去。
 * 所以这里拿同一批语料喂两份实现、逐个字符对比；也钉住那份"先 Bearer 后 key"的顺序陷阱。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { redactSecrets as pluginRedact } from '../src/pro-tester/domain/redact.js';
import { redactSecrets as upstreamRedact } from '../src/utils/diag.js';
import { stripComments } from './helpers/source-scan.js';
import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import type { Evidence } from '../src/pro-tester/domain/types.js';

/** 真实会出现在证据/报告里的一批文本：命令、curl 输出、env 打屏、鉴权报错。 */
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

test('同一批语料两份实现逐字一致：插件侧的规则不许与上游漂开', () => {
  for (const text of CORPUS) {
    assert.equal(pluginRedact(text), upstreamRedact(text), `这一条上两份脱敏结果不一致：${JSON.stringify(text)}`);
  }
});

test('Bearer 在 key 规则之前跑：否则 `authorization: Bearer <token>` 的令牌会原样留下', () => {
  const token = 'sk-live-abcdefgh12345678';
  const line = `authorization: Bearer ${token}`;
  const out = pluginRedact(line);
  assert.equal(out.includes(token), false, `令牌没被抹掉：${out}`);
  assert.equal(out, 'authorization: <redacted> <redacted>');
  // 同一个顺序陷阱在上游那份里也必须已经被避开（两份都要真的安全）。
  assert.equal(upstreamRedact(line), out);
});

test('常见拼法一个都不能漏：Bearer / x-api-key / api_key / APIKEY / access_token / password', () => {
  const sample = [
    'Bearer sk-live-abcdefgh12345678',
    'x-api-key: 9f8e7d6c5b4a39281706f5e4d3c2b1a0',
    'api_key=3f9a2b7c1d4e5f60',
    'APIKEY=deadbeefcafebabe',
    'access_token: eyJhbGciOiJIUzI1NiJ9.payload.sig',
    'password: hunter2hunter2',
  ].join('\n');
  const out = pluginRedact(sample);
  for (const secret of ['sk-live-abcdefgh12345678', '9f8e7d6c5b4a39281706f5e4d3c2b1a0', '3f9a2b7c1d4e5f60', 'deadbeefcafebabe', 'eyJhbGciOiJIUzI1NiJ9.payload.sig', 'hunter2hunter2']) {
    assert.equal(out.includes(secret), false, `这个还留在报告里：${secret}\n${out}`);
  }
});

test('两份实现的**源码规则**也一致：正则逐行对齐（脚本改一份就必须改另一份）', () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  const rulesOf = (source: string) =>
    source
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('.replace('))
      // 同一份规则里，注释行与代码行的排版允许不同（上游是紧凑版），只比 `.replace(...)` 这一串；
      // 行尾的 `,` / `;` 也随排版（上游是独立函数、插件侧是 `return (…)` 里的链式调用）。
      .map((line) => line.replace(/[,;]$/, ''));
  const plugin = rulesOf(read('../src/pro-tester/domain/redact.ts'));
  const upstream = rulesOf(read('../src/utils/diag.ts'));
  assert.ok(plugin.length >= 5, '插件侧至少要有 5 条规则（Bearer / key 名 / endpoint_ / sup_ / dsh-auth-）');
  assert.deepEqual(plugin, upstream, '两份脱敏规则漂了：改一份就必须同步另一份');
});

test('真出口也脱敏：归档进 evidence 的输出与报告渲染都抹过（不改出口就等于没脱敏）', () => {
  const mutations = readFileSync(fileURLToPath(new URL('../src/pro-tester/persistence/mutations.ts', import.meta.url)), 'utf8');
  const blocks = readFileSync(fileURLToPath(new URL('../src/pro-tester/reporting/blocks.ts', import.meta.url)), 'utf8');
  assert.match(mutations, /clipOutput\(redactSecrets\(input\.output\)\)/, '归档证据时要先脱敏再裁剪');
  assert.match(mutations, /command: redactSecrets\(input\.command\)/, '命令本身也要脱敏（它常常就是那行带 token 的 curl）');
  assert.match(blocks, /redactSecrets\(item\.output\)/, '渲染报告时二次脱敏（覆盖规则收紧前就存下的旧 run）');
  assert.match(blocks, /redactSecrets\(item\.command\)/, '渲染时命令也要脱敏');
});

test('证据附录也脱敏：交付物上不许出现"折叠里抹了、附录里没抹"的一半干净', () => {
  // 旧 run 的现场：证据是在归档那道防线之前存进 run 的（磁盘上就是明文）。
  const run = createRun('脱敏', { paths: ['src'] });
  const { finding } = recordFinding(run, { title: '接口报错被当成没有结果', kind: 'implementation', severity: 'major', area: '检索', cause: 'catch 里回空数组', source: 'host' });
  const token = 'sk-live-abcdefgh12345678';
  // 两条都是判据**认得出**的写法（带 Bearer 头、带 key 名）：规则只抹有标签的密钥，
  // 裸在正文里的 token 不认——所以这里不许拿一个规则本来就抓不到的串当反例（那会变成假红）。
  const raw: Evidence = { id: 'ev_old', command: `curl -H "Authorization: Bearer ${token}" https://api.example.com`, cwd: '/tmp/x', exitCode: 0, output: `api_key=3f9a2b7c1d4e5f60\n{"errorCode":"InvalidAPIKey"}`, at: Date.now(), source: 'host' };
  run.evidence.push(raw);
  finding.evidenceIds.push(raw.id);

  const report = renderReport(run);
  for (const secret of [token, '3f9a2b7c1d4e5f60']) {
    assert.equal(report.includes(secret), false, `报告里还有明文密钥（附录或证据折叠漏了）：${secret}`);
  }
  // 附录这一节真的渲染到了（不是"因为没渲染所以没泄漏"）。
  assert.match(report, /证据附录（1 条）[\s\S]*<redacted>/);
});

test('读盘也脱敏：老 run 文件里存的明文，读回后任何消费者都拿不到原文', () => {
  const token = 'sk-live-abcdefgh12345678';
  const run = createRun('读盘脱敏', { paths: ['src'] });
  const onDisk = JSON.parse(JSON.stringify(run)) as Record<string, unknown>;
  onDisk.evidence = [{ id: 'ev_old', command: `curl -H "Authorization: Bearer ${token}" x`, output: `token=${token}`, at: 1, source: 'host' }];

  const loaded = normalizeRun(onDisk);
  assert.equal(loaded.evidence[0]?.output.includes(token), false, '读盘后输出里还有明文密钥');
  assert.equal(loaded.evidence[0]?.command.includes(token), false, '读盘后命令里还有明文密钥');
  assert.match(loaded.evidence[0]?.output ?? '', /<redacted>/);
});

test('证据文本只从 `redactedEvidence` 一个出口出去：别处直接打印 `item.output` 就是漏', () => {
  // 只扫**去掉注释**之后的代码：注释里正大光明地写着"这里曾经漏过"，那不是泄漏。
  const code = stripComments(readFileSync(fileURLToPath(new URL('../src/pro-tester/reporting/markdown.ts', import.meta.url)), 'utf8'));
  const appendix = code.slice(code.indexOf('证据附录'));
  assert.match(appendix, /redactedEvidence\(raw\)/, '附录要先抹再打印');
  // 直接 `forEach((item` 拿原始 evidence 打印就是漏的那次（名字 `raw` 是为了让这里的判据一眼可读）。
  assert.doesNotMatch(appendix, /forEach\(\(item/, '附录不许拿原始 evidence 直接打印');
});
