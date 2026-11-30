/**
 * 随包发布的「契约校验器」这条链路：**schema 文件（规范 JSON）+ 零依赖 CLI**。
 *
 * 起因也是那次真事故（一个没转义的 ASCII 双引号 → `MALFORMED_RESPONSE` → 整轮探针白跑）：
 * 光靠宿主在事后校验不够——子代理需要**在交回之前自己就能校**。所以插件的 `skills/json-contract/`
 * 里带两份 draft-07 的 schema 与一支只用 `node:` 标准库的校验器，探针提示词把路径交给它。
 *
 * 这一组钉三件事：
 *
 * 1. **CLI 的行为**：合格 → 0；结果有问题（不是合法 JSON / 不合契约 / 文件不在）→ 1；用法或 schema
 *    有问题 → 2。退出码是子代理唯一的判据，含糊了它就会把"调用方式错了"当成"我的结果错了"。
 * 2. **与宿主校验器同判**：同一份 schema，CLI 与 `@deepseek-ai/dsh-tools` 的 `validateJsonSchemaValue`
 *    对同一批样例必须给出同一个结论——两套实现只有在**样例上证明一致**才叫"同一份判据"。
 * 3. **文件与代码同源**：`skills/json-contract/*.schema.json` 与 TS 里那份 schema 对象逐字一致
 *    （注解除外）。JSON 是给子代理看的脸，TS 是宿主用的本体，漂了就会出现"自己校过、宿主不认"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import { CHECK_OUTPUT_SCHEMA } from '../src/pro-tester/dispatch/check.js';
import { CHILD_OUTPUT_SCHEMA } from '../src/pro-tester/dispatch/prompt.js';

/** 两份契约的 schema 本体（TS 侧；`skills/json-contract/*.json` 是它给子代理看的脸）。 */
const OUTPUT_CONTRACTS = { probe: CHILD_OUTPUT_SCHEMA, check: CHECK_OUTPUT_SCHEMA } as const;
import { scratchPath } from './helpers/scratch.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const CONTRACTS = join(REPO, 'skills', 'json-contract');
const VALIDATOR = join(CONTRACTS, 'validate.mjs');

/** 跑一次 CLI，拿到退出码与输出（不抛：退出码本身就是被测对象）。 */
function run(args: string[]): { code: number; out: string; err: string } {
  try {
    const out = execFileSync('node', [VALIDATOR, ...args], { encoding: 'utf8' });
    return { code: 0, out, err: '' };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return { code: failure.status ?? -1, out: failure.stdout ?? '', err: failure.stderr ?? '' };
  }
}

/** 把一份内容写进临时文件（一次测试一份，互不干扰）。 */
function write(name: string, content: string): string {
  const path = scratchPath(name);
  writeFileSync(path, content);
  return path;
}

const OK_PROBE = { summary: 's', commandsRun: [{ command: 'echo ok', output: 'ok', exitCode: 0 }], findings: [{ title: 't', kind: 'bug', severity: 'major', area: 'a', cause: 'c' }] };

test('CLI：合格 → 0；不合契约 / 不是合法 JSON / 文件不在 → 1（附精确到路径的理由）', () => {
  const ok = write('ok-probe.json', JSON.stringify(OK_PROBE));
  const passed = run([ok, '--kind', 'probe']);
  assert.equal(passed.code, 0, passed.err);
  assert.match(passed.out, /^OK/);

  const missing = write('miss-probe.json', JSON.stringify({ ...OK_PROBE, findings: [{ title: 't', kind: 'bug', severity: 'major', area: 'a' }] }));
  const shape = run([missing, '--kind', 'probe']);
  assert.equal(shape.code, 1);
  assert.match(shape.err, /result\.findings\[0\]\.cause 是必填的/, '违规要指到具体字段（模型照着改）');

  const enumBad = write('enum-probe.json', JSON.stringify({ ...OK_PROBE, findings: [{ title: 't', kind: '没这个词', severity: 'major', area: 'a', cause: 'c' }] }));
  assert.match(run([enumBad, '--kind', 'probe']).err, /result\.findings\[0\]\.kind 只能是/);

  // 真事故的形状：一个没转义的 ASCII 双引号，整段不是合法 JSON。
  const broken = write('broken-probe.json', '{"summary": "它认为"没改就不写"的短路挡不住", "commandsRun": [], "findings": []}');
  const parsed = run([broken, '--kind', 'probe']);
  assert.equal(parsed.code, 1);
  assert.match(parsed.err, /不是合法 JSON/);
  assert.match(parsed.err, /没转义的 ASCII 双引号/, '要把最可能的原因直接说出来');

  assert.equal(run([scratchPath('nope.json'), '--kind', 'probe']).code, 1, '文件不在是"结果有问题"这一档');
});

test('CLI：用法或 schema 有问题 → 2（别让子代理把"调用方式错了"当成"我的结果错了"）', () => {
  const ok = write('ok2-probe.json', JSON.stringify(OK_PROBE));
  const noKind = run([ok]);
  assert.equal(noKind.code, 2);
  assert.match(noKind.err, /--kind/);

  // 子集之外的 schema 关键字（draft-07 的 maxLength）：报 2，并说清是 schema 的问题。
  const badSchema = write('bad.schema.json', JSON.stringify({ type: 'object', properties: { title: { type: 'string', maxLength: 3 } }, required: ['title'], additionalProperties: false }));
  const unsupported = run([ok, '--schema', badSchema]);
  assert.equal(unsupported.code, 2);
  assert.match(unsupported.err, /maxLength/);
  assert.match(unsupported.err, /不是你的结果的问题/);
});

test('CLI 与宿主的校验器同判：同一份 schema、同一批样例，结论必须一致', () => {
  const corpus: { kind: 'probe' | 'check'; value: unknown }[] = [
    { kind: 'probe', value: OK_PROBE },
    { kind: 'probe', value: { ...OK_PROBE, findings: [{ title: 't', kind: 'bug', severity: 'major', area: 'a' }] } },
    { kind: 'probe', value: { ...OK_PROBE, findings: [{ title: 't', kind: '没这个词', severity: 'major', area: 'a', cause: 'c' }] } },
    { kind: 'probe', value: { ...OK_PROBE, findings: [{ title: 't', kind: 'bug', severity: 'major', area: 'a', cause: 'c', extra: 1 }] } },
    { kind: 'probe', value: { ...OK_PROBE, commandsRun: '不是数组' } },
    { kind: 'probe', value: { summary: 's', findings: [] } },
    { kind: 'check', value: { findingId: 'f_1', status: 'fixed', commandsRun: [] } },
    { kind: 'check', value: { findingId: 'f_1', status: '看不太出来', commandsRun: [] } },
    { kind: 'check', value: { findingId: 'f_1', status: 'fixed', commandsRun: [], findings: [] } },
  ];
  for (const [index, item] of corpus.entries()) {
    const file = write(`corpus-${index}.json`, JSON.stringify(item.value));
    const cli = run([file, '--kind', item.kind]).code;
    const host = validateJsonSchemaValue(OUTPUT_CONTRACTS[item.kind] as never, item.value, item.kind).length > 0 ? 1 : 0;
    assert.equal(cli, host, `第 ${index} 条样例两套实现不一致：CLI=${cli}，宿主=${host}`);
  }
});

test('真事故的复刻：一个没转义的 ASCII 双引号让整段 JSON 解析不了——这正是自校验要挡住的东西', () => {
  // 2026-10-12：子会话 9607cc29 的第 80 步，23 KB 的 arguments 里这处引号没转义 →
  // provider 侧 JSON.parse 失败 → MALFORMED_RESPONSE → 整轮（80 步/100 条命令）白跑。
  const broken = '{"summary": "它认为"没改就不写"的短路挡不住它们", "commandsRun": [], "findings": []}';
  assert.throws(() => JSON.parse(broken), SyntaxError, '这就是那次 MALFORMED_RESPONSE 的起点');
  // 同一句话用中文引号就没事（提示词里让模型这么写），并且能被契约校验放行。
  const fixed = '{"summary": "它认为「没改就不写」的短路挡不住它们", "commandsRun": [], "findings": []}';
  assert.deepEqual(validateJsonSchemaValue(CHILD_OUTPUT_SCHEMA as never, JSON.parse(fixed) as unknown, 'probe'), []);
});

test('schema 文件与 TS 里那份同源（注解除外）：漂了就会出现"自己校过、宿主不认"', () => {
  const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description', 'default', 'examples']);
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node as Record<string, unknown>)
          .filter(([key]) => !ANNOTATIONS.has(key))
          .map(([key, value]) => [key, strip(value)]),
      );
    }
    return node;
  };
  for (const [kind, file] of [['probe', 'probe.result.schema.json'], ['check', 'check.result.schema.json']] as const) {
    const onDisk = JSON.parse(readFileSync(join(CONTRACTS, file), 'utf8')) as unknown;
    assert.deepEqual(strip(onDisk), strip(OUTPUT_CONTRACTS[kind]), `${file} 与 TS 的 ${kind} 契约不一致——改一处要同时改另一处`);
    // 头部还得是规范 JSON（人读的那份）：$schema 与 description 必须在。
    const head = onDisk as { $schema?: unknown; description?: unknown };
    assert.match(String(head.$schema), /json-schema\.org\/draft-07/, '要写明 $schema');
    assert.equal(typeof head.description, 'string', '要有一句人话说明这份契约是干什么的');
  }
});

test('文件交付契约示例本身必须一次通过 structured_output 的 schema 校验（不能被必填键打回）', async () => {
  const { resultFileContract } = await import('../src/pro-tester/dispatch/schema.js');
  const extractJson = (text: string): unknown => {
    const m = /```json\n([\s\S]*?)\n```/.exec(text);
    assert.ok(m, `交付契约里应包含 JSON 示例：${text}`);
    return JSON.parse(m[1]!);
  };
  const probeStub = extractJson(resultFileContract('probe', '.pro-tester/results/run_1/probe-1.json'));
  assert.deepEqual(validateJsonSchemaValue(CHILD_OUTPUT_SCHEMA as never, probeStub, 'probe'), []);

  const checkRaw = resultFileContract('check', '.pro-tester/results/run_1/check-f_1.json', 'f_1')
    .replace('fixed | unfixed | unclear | obsolete', 'fixed');
  const checkStub = extractJson(checkRaw);
  assert.deepEqual(validateJsonSchemaValue(CHECK_OUTPUT_SCHEMA as never, checkStub, 'check'), []);
});
