// persistence/config.ts 是范围内唯一有 IO 却一条日志都没有的文件，两个 catch 都静默：
//   ① 坏文件时开关取值与文件头写明的规矩相反；② 保存一个开关会把别的开关一起抹掉。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'probe6-cfg-'));
process.env.MESH_PRO_TESTER_HOME = home;
const { configFlag, writeConfigFlag, readConfig, configPath } = await import('../../src/pro-tester/persistence/config.js');
/** 真用户手改一个逗号就会写坏。 */
const corrupt = () => writeFileSync(configPath(), '{ "fixLoop": true,  <- 手改坏的 JSON\n');

test('config.json 不是合法 JSON 时开关必须当作关（文件头写死的规矩），而且要留痕', () => {
  corrupt();
  const said: string[] = [];
  const real = { warn: console.warn, info: console.info, error: console.error };
  const spy = (...args: unknown[]) => void said.push(args.map(String).join(' '));
  console.warn = spy; console.info = spy; console.error = spy;
  let value: boolean;
  try {
    value = configFlag('DSH_PRO_TESTER_FIX_LOOP', 'fixLoop', true);
  } finally {
    console.warn = real.warn; console.info = real.info; console.error = real.error;
  }
  assert.equal(value, false, '文件头写明"文件不存在 / 不是合法 JSON / 键不是布尔 —— 一律当作关"，坏文件不许被当作开');
  assert.ok(said.length > 0, '配置读不出来必须留一行（现在整个文件一条日志都没有）');
});

test('保存一个开关不许抹掉别的开关：坏文件 + 保存一次 = 其余开关凭空消失', () => {
  writeFileSync(configPath(), `${JSON.stringify({ reuseChildren: true, keepTemp: true }, null, 2)}\n`);
  corrupt();
  writeConfigFlag('fixLoop', false);
  assert.deepEqual(readConfig(), { reuseChildren: true, keepTemp: true, fixLoop: false }, '合并底是 readConfig()，坏文件被吞成 {} ——其余开关被静默覆盖');
});
