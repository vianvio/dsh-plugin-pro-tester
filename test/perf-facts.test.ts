/**
 * 性能方向的事实工具：**机械可查的损耗形状**（同步 IO、循环里 await/线性查找、模块级可变容器、
 * 整份读入、深拷贝、循环拼接）。
 *
 * 夹具按"正反面各一条"摆：每条线索都要能被点到行，而**不该被算进去的东西**（函数内局部数组的 push、
 * 只读不增长的代码）一条都不许出现——这个事实的价值全在信噪比上，噪声大的清单探针会直接不看。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { perfFacts } from '../src/pro-tester/analysis/facts/perf.js';

function repo(files: Record<string, string>): { root: string; files: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'perf-facts-'));
  const paths: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
    paths.push(full);
  }
  return { root, files: paths };
}

test('性能事实：同步 IO、循环里 await、循环里线性查找、模块级容器与写入点、整份读入、深拷贝、循环拼接', async () => {
  const { root, files } = repo({
    'src/sync-io.ts': "import { existsSync, readFileSync } from 'node:fs';\nexport const load = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');\n",
    'src/await-loop.ts': "export async function loadAll(ids: string[], fetchOne: (id: string) => Promise<string>) {\n  const out: string[] = [];\n  for (const id of ids) {\n    out.push(await fetchOne(id));\n  }\n  return out;\n}\n",
    'src/linear-loop.ts': "export const intersect = (left: string[], right: string[]) => {\n  const hits: string[] = [];\n  for (const item of left) {\n    if (right.includes(item)) hits.push(item);\n  }\n  return hits;\n};\n",
    'src/cache.ts': "export const cache = new Map<string, string>();\nexport const remember = (key: string, value: string) => cache.set(key, value);\n",
    'src/cache-writer.ts': "import { cache } from './cache.js';\nexport const warm = (entries: [string, string][]) => entries.forEach(([key, value]) => cache.set(key, value));\n",
    'src/buffer.ts': "export const decode = (text: string) => JSON.parse(text);\nexport const clone = (value: unknown) => JSON.parse(JSON.stringify(value));\n",
    'src/concat.ts': "export const render = (items: string[]) => {\n  let out = '';\n  for (const item of items) {\n    out += item;\n  }\n  return out;\n};\n",
    'src/clean.ts': "export const add = (items: string[], item: string) => [...items, item];\n",
  });

  const facts = await perfFacts.collect({ root, repoRoot: root, files });
  assert.equal(facts.length, 6, '六条事实：计数 + 五个清单');
  const [counts, syncIo, awaitLoop, linearLoop, containers, buffers] = facts.map((fact) => fact.output);

  // 计数要能被别人复算：每一类各有几条，一眼看得见。
  assert.match(counts!, /同步 IO 2 处/);
  assert.match(counts!, /循环里 await 1 处/);
  assert.match(counts!, /循环里线性查找 1 处/);
  assert.match(counts!, /模块级可变容器 1 个 \/ 写入点 2 处/);
  assert.match(counts!, /整份读入\/JSON\.parse 3 处/);
  assert.match(counts!, /JSON 深拷贝 1 处/);
  assert.match(counts!, /循环里拼字符串 1 处/);

  assert.match(syncIo!, /sync-io\.ts:\d+: 同步 IO/, '同步 IO 要指到行');
  assert.match(awaitLoop!, /await-loop\.ts:\d+: 循环里 await/, '循环里 await 要指到行');
  assert.match(linearLoop!, /linear-loop\.ts:\d+: 循环里线性查找/, '循环里的 includes 是 O(n²) 形状');

  // 模块级容器：声明与写入分开列；跨文件的写入也算。
  assert.match(containers!, /cache\.ts:\d+: cache（模块级容器）/, '模块级容器要指到行');
  assert.match(containers!, /cache\.ts:\d+: cache\.set（写入点）/);
  assert.match(containers!, /cache-writer\.ts:\d+: cache\.set（写入点）/, '写入在另一个文件里也要找到');
  // 函数内局部数组（`const out = []` / `hits.push`）不是模块级状态，不许混进来。
  assert.doesNotMatch(containers!, /（模块级容器）[\s\S]*await-loop\.ts|await-loop\.ts[\s\S]*（模块级容器）/);
  assert.doesNotMatch(containers!, /out\.push|hits\.push/, '局部数组的 push 不是无界增长的写入点');

  // 整份读入 / 深拷贝 / 循环拼接：同一个文件里的三个信号都要在。
  assert.match(buffers!, /sync-io\.ts:\d+: 整份读入/);
  assert.match(buffers!, /buffer\.ts:\d+: 整份读入 \/ JSON\.parse/);
  assert.match(buffers!, /buffer\.ts:\d+: JSON 深拷贝/);
  assert.match(buffers!, /concat\.ts:\d+: 循环里拼字符串/);

  // 干净的代码一条都不许被点到。
  assert.doesNotMatch(facts.map((fact) => fact.output).join('\n'), /clean\.ts/);
});

test('性能事实：没有损耗形状时如实说"没有"，而不是留一段空白', async () => {
  const { root, files } = repo({ 'src/clean.ts': "export const add = (items: string[], item: string) => [...items, item];\n" });
  const facts = await perfFacts.collect({ root, repoRoot: root, files });
  const [, syncIo, awaitLoop, linearLoop, containers, buffers] = facts.map((fact) => fact.output);

  assert.match(facts[0]!.output, /同步 IO 0 处[\s\S]*模块级可变容器 0 个 \/ 写入点 0 处/);
  assert.match(syncIo!, /（没有同步 IO）/);
  assert.match(awaitLoop!, /（没有在循环里 await）/);
  assert.match(linearLoop!, /（没有循环里的线性查找）/);
  assert.match(containers!, /（范围内没有模块级可变容器）/);
  assert.match(buffers!, /（没有整份读入、深拷贝或循环拼接）/);
});

test('性能事实：清单超过 30 条时如实说"还有几条未列出"（别让探针把前 30 条当成全部）', async () => {
  const lines = Array.from({ length: 35 }, (_, index) => `export const f${index} = () => readFileSync('${index}', 'utf8');`);
  const { root, files } = repo({ 'src/many.ts': `${lines.join('\n')}\n` });
  const facts = await perfFacts.collect({ root, repoRoot: root, files });
  const syncIo = facts[1]!.output;

  assert.match(facts[0]!.output, /同步 IO 35 处/);
  const shown = syncIo.split('\n').filter((line) => line.includes('同步 IO'));
  assert.equal(shown.length, 30, '只展开 30 条');
  assert.match(syncIo, /…（还有 5 处未列出；完整清单在证据里）/, '截断要写清楚还剩几条');
});

test('性能事实：行号是源文件的真实行号（块注释不许把后面的行号顶掉）', async () => {
  // 真事故：`stripComments` 从前把整段块注释连同换行一起删掉，于是头注释有几行、后面所有"文件:行"
  // 就往前漂几行——本仓库每个文件都有头注释，探针照着一个错行号去看，看到的是另一段代码。
  const header = '/**\n * 一份有头注释的文件。\n * 注释里还引用了 readFileSync("假的") 当例子。\n */\n';
  const { root, files } = repo({ 'src/lines.ts': `${header}\nexport const load = (path: string) => readFileSync(path, 'utf8');\n` });
  const facts = await perfFacts.collect({ root, repoRoot: root, files });
  const syncIo = facts[1]!.output;

  assert.match(syncIo, /lines\.ts:6: 同步 IO/, '块注释占 4 行，真实调用在第 6 行');
  assert.doesNotMatch(syncIo, /lines\.ts:2: 同步 IO/, '注释里提到的调用不算，行号也不许漂');
});

test('性能事实：循环里的形状只算循环体内——循环之后的 await/.find/+= 不许被算进去', async () => {
  // 真事故：三条正则都是 `for|while ... [\s\S]{0,200}` 的固定窗口，窗口会跨过循环的 `}`，
  // 循环之后的 await/.find/+= 被算成"循环里"（4 条里 3 条误报），行号还指回循环头。
  const { root, files } = repo({
    'src/loop-body.ts': [
      'export async function afterLoop(xs: number[]) {',
      '  for (const x of xs) {',
      '    console.log(x);',
      '  }',
      '  await Promise.resolve();',
      '}',
      '',
      'export async function inLoop(xs: number[]) {',
      '  for (const x of xs) {',
      '    await Promise.resolve(x);',
      '  }',
      '}',
      '',
      'export function afterLoopFind(xs: number[], ys: number[]) {',
      '  for (const x of xs) {',
      '    console.log(x);',
      '  }',
      '  return ys.find((y) => y > 0);',
      '}',
      '',
      'export function afterLoopConcat(xs: number[]) {',
      '  for (const x of xs) {',
      '    console.log(x);',
      '  }',
      "  let s = '';",
      "  s += 'done';",
      '  return s;',
      '}',
      '',
    ].join('\n'),
  });
  const facts = await perfFacts.collect({ root, repoRoot: root, files });
  const [counts, , awaitLoop, linearLoop, , buffers] = facts.map((fact) => fact.output);

  assert.match(counts!, /循环里 await 1 处/);
  assert.match(counts!, /循环里线性查找 0 处/);
  assert.match(counts!, /循环里拼字符串 0 处/);
  assert.match(awaitLoop!, /loop-body\.ts:10: 循环里 await/, '行号是体内那条 await（第 10 行），不是循环头');
  assert.doesNotMatch(awaitLoop!, /loop-body\.ts:5:/, '循环之后的 await（第 5 行）不算');
  assert.match(linearLoop!, /（没有循环里的线性查找）/, '.find 在循环之后（第 18 行），不算');
  assert.doesNotMatch(buffers!, /拼字符串/, '+= 在循环之后（第 25 行），不算');
});

test('性能事实：行号是建一次索引 + 二分算的——8000 条命中按线性时间跑完，且行号精确', async () => {
  // 真事故：`text.slice(0, index).split('\n').length` 是 O(前缀)，单文件 O(命中数 × 文件长度)：
  // 8000 条命中实测 1115ms、16000 条 4390ms，而且全是同步 IO 挡在宿主事件循环上。
  const lines = Array.from({ length: 8000 }, (_, index) => `export const v${index} = readFileSync('/tmp/x${index}', 'utf8');`);
  const { root, files } = repo({ 'src/big.ts': `${lines.join('\n')}\n` });

  const started = performance.now();
  const facts = await perfFacts.collect({ root, repoRoot: root, files });
  const elapsed = performance.now() - started;

  assert.match(facts[0]!.output, /同步 IO 8000 处/);
  assert.ok(elapsed < 400, `8000 条命中必须接近线性（旧实现实测 1115ms；这次 ${elapsed.toFixed(0)}ms）`);
  const syncIo = facts[1]!.output.split('\n');
  assert.match(syncIo[0]!, /big\.ts:1: 同步 IO/, '第 1 条在第 1 行');
  assert.match(syncIo[29]!, /big\.ts:30: 同步 IO/, '第 30 条在第 30 行（索引 + 二分的结果与真实行号一致）');
});

