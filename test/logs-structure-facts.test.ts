/**
 * 两个新事实工具的测试：**日志与排查链路**（可运维性方向）与**目录结构**（架构方向）。
 *
 * 都是机械可查的线索，所以夹具就摆成"正反面各一条"：静默的 catch / 只有固定文案的日志 /
 * 有 IO 却零日志的文件；散落的源文件 / 命名混用 / 过深嵌套。
 *
 * 日志这条事实是这套工具里被真事故咬得最多的一条，夹具因此摆全了四类形态：
 * `diag.*` / `deps.log?.()` / `logRpc()` / `sharedLog()`（本插件自己的日志通道）、
 * 带插值的模板（不是固定文案）、以及**字符串里写着 `console.log(` 与中文「catch」**（不是调用点、不是 catch）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logFacts } from '../src/pro-tester/analysis/facts/logs.js';
import { structureFacts } from '../src/pro-tester/analysis/facts/structure.js';

function repo(files: Record<string, string>): { root: string; files: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'logs-facts-'));
  const paths: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
    paths.push(full);
  }
  return { root, files: paths };
}

test('日志事实：静默的 catch、只有固定文案的日志、有 IO 却零日志的文件都要被点出来', async () => {
  const { root, files } = repo({
    'src/good.ts': "import { readFileSync } from 'node:fs';\nexport const run = (p: string) => {\n  try {\n    const text = readFileSync(p, 'utf8');\n    logger.info('read done', { path: p, bytes: text.length });\n    return text;\n  } catch (error) {\n    logger.error('read failed', { path: p, error });\n    throw error;\n  }\n};\n",
    'src/silent.ts': "export const run = () => {\n  try {\n    return JSON.parse('{');\n  } catch (error) {\n  }\n};\n",
    'src/fixed-text.ts': "export const done = () => {\n  console.log('finished');\n};\n",
    'src/io-no-log.ts': "import { writeFileSync } from 'node:fs';\nexport const save = (p: string, text: string) => writeFileSync(p, text);\n",
  });

  const facts = await logFacts.collect({ root, repoRoot: root, files });
  assert.equal(facts.length, 4, '四条事实：调用点/静默 catch/固定文案/零日志的 IO 文件');
  const [calls, silent, fixed, ioNoLog] = facts.map((fact) => fact.output);

  assert.match(calls!, /info=1/, '级别分布要能看见');
  assert.match(calls!, /error=1/);
  assert.match(calls!, /good\.ts {2}2 条/, '每个文件打了多少条');
  assert.doesNotMatch(calls!, /silent\.ts/, '一条日志都没有的文件不该出现在调用点清单里');

  assert.match(silent!, /silent\.ts:4: catch 里既没有日志也没有抛出/, '静默的错误路径要指到行');
  assert.doesNotMatch(silent!, /good\.ts/, 'catch 里有 logger.error + throw 的不算静默');

  assert.match(fixed!, /fixed-text\.ts:\d+: console\.log\(（只有固定文案）/, '只有固定文案的日志证明不了当时发生了什么');
  assert.doesNotMatch(fixed!, /good\.ts/, '带 path/error 的日志不算固定文案');

  assert.match(ioNoLog!, /io-no-log\.ts/, '做 IO 却一条日志都没有的文件是排查链路的断点');
  assert.doesNotMatch(ioNoLog!, /good\.ts/, 'good.ts 有日志');
});

test('日志事实：本插件自己的日志通道（diag.* / deps.log?.(…) / logRpc / sharedLog / log.*）一个都不许漏', async () => {
  // 真事故：LOG_CALL 只认 console/logger/log，本插件 22 条 diag.*、16 条 deps.log?.、3 条 logRpc
  // 一条都匹配不到——host/install.ts 的 10 条结构化日志完全不在"打了日志的文件"里。
  const { root, files } = repo({
    'src/channels.ts': [
      "diag.info('load', 'x');",
      "diag.warn('slow', { ms: 12 });",
      "diag.error('boom', error);",
      "deps.log?.('面板清空了 run');",
      "deps.log('另一种写法');",
      "logRpc(diag, 'rpc failure', { ms: 1 });",
      "sharedLog('pro-tester-host');",
      "ctx.logger.warn('warn via ctx');",
      "this.logger.error('error via this');",
      "this.log('log via this');",
      "log.debug('debug via bare log');",
      '',
    ].join('\n'),
  });
  const [calls] = (await logFacts.collect({ root, repoRoot: root, files })).map((fact) => fact.output);

  assert.match(calls!, /日志调用点共 11 条/, '十一种形态都要算成调用点');
  assert.match(calls!, /channels\.ts {2}11 条/);
  for (const level of ['debug=1', 'info=1', 'warn=2', 'error=2', 'log=5']) {
    assert.match(calls!, new RegExp(level.replace('.', '\\.')), `级别分布要覆盖 ${level}`);
  }
});

test('日志事实：字符串/注释里写的 console.log 与「catch」不是调用点、不是 catch（diag.warn 记过的 catch 也不算静默）', async () => {
  const { root, files } = repo({
    // 只有文档字符串，零真实调用点、零真实 catch。
    'src/doc-only.ts': "export const help = '出错时要 catch 住：不要让它静默';\nexport const sample = '示例：console.log(\"failed\") 证明不了当时发生了什么';\nexport function ok() {\n  return 1;\n}\n",
    // 模板里有插值 → 不是固定文案；对象字面量与标识符参数同理。
    'src/fixed-vs-dynamic.ts': "export const build = (mark: string, obj: object) => {\n  console.warn(`[${mark}]`);\n  console.log('plain');\n  console.log({ obj });\n  console.log(obj);\n};\n",
    // catch 体里用 diag.warn 记过：不算"静默"（diag 是本插件唯一的结构化日志器）。
    'src/diag-catch.ts': "export const run = () => {\n  try {\n    return JSON.parse('{');\n  } catch (error) {\n    diag.warn('parse failed', { error });\n    return null;\n  }\n};\n",
    // 注释里出现「catch」，没有真实 catch。
    'src/comment-catch.ts': "// 这里的 catch 只是文档，不是真的 catch\nexport const value = 1;\n",
  });

  const facts = await logFacts.collect({ root, repoRoot: root, files });
  const [calls, silent, fixed] = facts.map((fact) => fact.output);

  assert.match(calls!, /日志调用点共 5 条/, '只有 fixed-vs-dynamic 的 4 条与 diag-catch 的 1 条是真调用点：字符串里的 console.log 不算');
  assert.doesNotMatch(calls!, /doc-only\.ts/, '文档字符串里的 console.log( 不是调用点');
  assert.match(calls!, /fixed-vs-dynamic\.ts {2}4 条/);
  assert.match(calls!, /diag-catch\.ts {2}1 条/);

  assert.doesNotMatch(silent!, /doc-only\.ts/, '字符串里的「catch」不是 catch');
  assert.doesNotMatch(silent!, /comment-catch\.ts/, '注释里的「catch」不是 catch');
  assert.doesNotMatch(silent!, /diag-catch\.ts/, 'catch 体里写了 diag.warn 的不算静默');
  assert.doesNotMatch(silent!, /fixed-vs-dynamic\.ts/, '没有任何 catch 的文件不该出现在静默清单里');

  // 固定文案：`[${mark}]` 是插值模板、{ obj } 是对象、obj 是标识符——都不算固定；只有 'plain' 算。
  assert.match(fixed!, /共 1 条只有固定文案/, "只有 console.log('plain') 这一条固定文案");
  assert.match(fixed!, /fixed-vs-dynamic\.ts:\d+: console\.log\(（只有固定文案）/, "console.log('plain') 是唯一的固定文案");
  assert.doesNotMatch(fixed!, /console\.warn\(/, '插值模板不是固定文案');
  assert.doesNotMatch(fixed!, /\{ obj \}|console\.log\(obj/, '对象/标识符参数不是固定文案');
});

test('日志事实：静默 catch 超过 40 条时如实说"还有 N 条未列出"，别让探针把前 40 条当全部', async () => {
  const body = Array.from({ length: 45 }, (_, index) => `export function f${index}() {\n  try { return ${index}; } catch {\n    return 0;\n  }\n}\n`).join('\n');
  const { root, files } = repo({ 'src/many.ts': `${body}\n` });
  const facts = await logFacts.collect({ root, repoRoot: root, files });
  const [, silent] = facts.map((fact) => fact.output);

  assert.match(silent!, /共 45 条静默 catch/, '总条数要写出来');
  const lines = silent!.split('\n').filter((line) => line.includes('catch 里既没有日志也没有抛出'));
  assert.equal(lines.length, 40, '只展开 40 条');
  assert.match(silent!, /…（还有 5 条未列出）/, '截断要写清楚还剩几条');
});

test('日志事实：读不动的文件要如实列出来，不许当成"没有日志的空文件"', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('root 用户下 chmod 000 仍然可读，测不了权限拒绝');
    return;
  }
  const { root, files } = repo({
    'src/readable.ts': "console.log('ok');\n",
    'src/unreadable.ts': "writeFileSync('x', 'y');\n",
  });
  chmodSync(join(root, 'src/unreadable.ts'), 0o000);

  const facts = await logFacts.collect({ root, repoRoot: root, files });
  const [calls, , , io] = facts.map((fact) => fact.output);

  assert.match(calls!, /读不了，未计入：src\/unreadable\.ts：.*[Pp]ermission denied/, '读不了的文件要带原因列出来');
  assert.match(calls!, /readable\.ts {2}1 条/, '能读的文件照常统计');
  const ioList = io!.split('这些文件读不了')[0]!;
  assert.doesNotMatch(ioList, /unreadable\.ts/, '读不了的文件不许被断言成"有 IO 却零日志"');
  assert.match(io!, /读不了，未计入：src\/unreadable\.ts/, '读不了这件事本身要出现在文件级事实里');
});

test('目录结构事实：顶层目录、散落文件、命名混用、过深嵌套', async () => {
  const { root, files } = repo({
    'loose.ts': 'export const a = 1;\n', // 散在范围根上
    'src/core/deep/one/two/three/leaf.ts': 'export const b = 2;\n', // 过深嵌套
    'src/core/normal.ts': 'export const c = 3;\n',
    'src/Other_Dir/odd.ts': 'export const d = 4;\n',
    'src/Other_Dir/anotherDir/mixed.ts': 'export const e = 5;\n', // 同一个父目录下两种风格
  });

  const facts = await structureFacts.collect({ root, repoRoot: root, files });
  const [top, loose, mixed, deep, all] = facts.map((fact) => fact.output);
  assert.match(top!, /src\/ {2}4 个文件/, '顶层目录与文件数一眼看全');
  assert.match(loose!, /loose\.ts/, '散在范围根上的源文件要点出来');
  assert.match(mixed!, /Other_Dir/, '同一个父目录下命名风格混用要点出来');
  assert.match(deep!, /leaf\.ts/, '过深嵌套要列出来');
  assert.match(all!, /src\/core\/normal\.ts/, '结构结论要能按路径复算');
});
