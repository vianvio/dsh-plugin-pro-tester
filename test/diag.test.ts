/**
 * `src/utils/diag.ts` 的两条对外契约：**级别要走对应的 console 通道**、**密钥兜底要认得出变形的 key**。
 *
 * 两条都是审计发现的缺口（f_2b79c0de / f_aa842897）：三个级别全写 console.warn，出了进程就只剩一个
 * 字符；`x-api-key: …` 这种拼法原样进了报告。这个模块是 vendored 的最小集合，没有别的测试看着它。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DiagLog, redactSecrets } from '../src/utils/diag.js';

type Channel = 'log' | 'info' | 'warn' | 'error';

/** 替换 console 的四个方法，收集"哪一行走了哪条通道"，跑完还原。 */
function withConsoleSpies(run: () => void): { channel: Channel; line: string }[] {
  const calls: { channel: Channel; line: string }[] = [];
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  const capture =
    (channel: Channel) =>
    (...args: unknown[]) => {
      calls.push({ channel, line: args.map((value) => String(value)).join(' ') });
    };
  console.log = capture('log');
  console.info = capture('info');
  console.warn = capture('warn');
  console.error = capture('error');
  try {
    run();
  } finally {
    console.log = original.log;
    console.info = original.info;
    console.warn = original.warn;
    console.error = original.error;
  }
  return calls;
}

test('diag 三个级别各走各的 console 通道（真发现 f_2b79c0de）', () => {
  const log = new DiagLog('probe');
  const calls = withConsoleSpies(() => {
    log.info('rpc', 'info 行');
    log.warn('rpc', 'warn 行');
    log.error('rpc', 'error 行');
  });

  assert.deepEqual(calls.map((call) => call.channel), ['info', 'warn', 'error'], 'error 必须走 console.error，info 走 console.info');
  assert.match(calls[0]!.line, /info 行/);
  assert.match(calls[1]!.line, /warn 行/);
  assert.match(calls[2]!.line, /error 行/);
  assert.ok(calls.every((call) => /\[probe\] rpc:/.test(call.line)), '控制台那份仍带 source 与 scope');

  // 内存条目里的级别一个字不变（下游按它筛）。
  assert.deepEqual(
    log.list().map((entry) => entry.level),
    ['info', 'warn', 'error'],
  );
});

test('redactSecrets 兜底：连字符/下划线/大小写变形都要抹掉（真发现 f_aa842897）', () => {
  const cases: [string, RegExp][] = [
    ['curl -H "x-api-key: abcd1234efgh" https://x', /x-api-key: <redacted>/],
    ['{"api_key":"abcd1234efgh"}', /"api_key":"<redacted>"/],
    ['apikey=abcd1234efgh', /apikey=<redacted>/],
    ['apiKey: abcd1234efgh', /apiKey: <redacted>/],
    ['authorization: Bearer abcd1234efgh', /authorization: <redacted>|authorization: Bearer <redacted>/],
    ['Bearer abcd1234efgh', /Bearer <redacted>/],
    ['access_token=abcd1234efgh', /access_token=<redacted>/],
    ['DSH_AUTH_TOKEN=abcd1234efgh', /DSH_AUTH_TOKEN=<redacted>/],
    ['password: "abcd1234efgh"', /password: "<redacted>"/],
    ['sharedSecret: abcd1234efgh', /sharedSecret: <redacted>/],
    ['credential=abcd1234efgh', /credential=<redacted>/],
    ['endpoint_abcdefgh1234', /endpoint_<redacted>/],
    ['https://x?token=abcd1234efgh', /token=<redacted>/],
  ];
  for (const [input, expected] of cases) {
    const redacted = redactSecrets(input);
    assert.match(redacted, expected, `没抹掉：${input} → ${redacted}`);
    assert.doesNotMatch(redacted, /abcd1234efgh/, `原值泄漏：${input} → ${redacted}`);
  }

  // 普通文本一个字都不动（兜底不是"到处乱抹"）。
  const plain = '[host] load: apply 完成 {"home":"/Users/x/.agent-mesh/pro-tester"}';
  assert.equal(redactSecrets(plain), plain);
  // 供给 id 是公开标识：留着好对账。
  assert.match(redactSecrets('supply sup_abc123'), /sup_abc123/);
});
