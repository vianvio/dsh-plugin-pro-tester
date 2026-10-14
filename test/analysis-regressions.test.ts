/**
 * analysis 层的回归测试：**52 条审核里属于"分析事实"那 17 条**的每一类修复各钉一条。
 *
 * 与 `analysis.test.ts` 分开是因为"修过的真事故"值得单独一册（500 行预算只管别堆成杂物间）；这里只放"修过的真事故"，
 * 不重复基础形态（基础形态在 analysis.test.ts / logs-structure-facts.test.ts / perf-facts.test.ts）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { collectFacts, dedupeFacts } from '../src/pro-tester/analysis/collect.js';
import { depsFacts } from '../src/pro-tester/analysis/facts/deps.js';
import { duplicateFacts } from '../src/pro-tester/analysis/facts/duplicates.js';
import { sizeFacts } from '../src/pro-tester/analysis/facts/size.js';
import { testFacts } from '../src/pro-tester/analysis/facts/tests.js';
import { createSourceAccess } from '../src/pro-tester/analysis/imports.js';

const textOf = (facts: { command: string; output: string }[]) => facts.map((fact) => `${fact.command}\n${fact.output}`).join('\n');

// ── 以下 5 组是 52 条审核里属于分析事实层的回归测试 ────────────────────────────────

test('deps 事实：注释里的 import 不是依赖（不造幽灵边/环/包）；只被注释提到过的源文件仍算没被测试引用', async () => {
  // 真事故：deps.ts 把原文交给 specifiersIn，注释里写的 `import … from './b.js'` 被算成真依赖——
  // 造出幽灵边、幽灵环、不存在的包 `not-a-real-package`；同一根因让 tests 事实漏报。
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'deps-comments-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), "// import { b } from './b.js';\n// import x from 'not-a-real-package';\nexport const a = 1;\n");
  writeFileSync(join(root, 'src', 'b.ts'), "/* import { a } from './a.js'; */\nexport const b = 2;\n");
  writeFileSync(join(root, 'src', 'never-tested.ts'), 'export const n = 1;\n');
  writeFileSync(
    join(root, 'test', 'comment-only.test.ts'),
    "// import { n } from '../src/never-tested.js';\nimport test from 'node:test';\ntest('x', () => {});\n",
  );
  const files = ['a.ts', 'b.ts', 'never-tested.ts'].map((name) => join(root, 'src', name));

  const deps = textOf(await depsFacts.collect({ root: join(root, 'src'), repoRoot: root, files }));
  assert.doesNotMatch(deps, /a\.ts → b\.ts|b\.ts → a\.ts/, '注释里的互相 import 不许造出边');
  assert.match(deps, /没有环/, '注释里的互相 import 不许造出环');
  assert.doesNotMatch(deps, /not-a-real-package/, '注释里提到的包不存在，不许出现在外部包列表里');
  assert.match(deps, /没有外部包依赖/);

  const tests = (await testFacts.collect({ root, repoRoot: root, files: [] }))[2]!.output;
  assert.match(tests, /src\/never-tested\.ts/, '只被注释提到过的源文件仍算"没有任何测试引用过"');
});

test('读不动源文件：duplicates / deps / size 三家都要如实列出，不许落成 0 个声明或"没有重复"', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('root 用户下 chmod 000 仍然可读，测不了权限拒绝');
    return;
  }
  // 真事故：duplicates 的私有 readText 读不到返回 null 直接跳过、deps 当空、size 记成 "secret.ts: 0"。
  const { mkdtempSync, writeFileSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'facts-unreadable-'));
  const good = join(root, 'good.ts');
  const secret = join(root, 'secret.ts');
  writeFileSync(good, 'export const a = 1;\n');
  writeFileSync(secret, 'export const s = 2;\n');
  chmodSync(secret, 0o000);
  const scope = { root, repoRoot: root, files: [good, secret] };

  for (const [provider, facts] of [
    ['duplicates', await duplicateFacts.collect(scope)],
    ['deps', await depsFacts.collect(scope)],
    ['size', await sizeFacts.collect(scope)],
  ] as const) {
    const text = textOf(facts);
    assert.match(text, /读不了，未计入：secret\.ts/, `${provider} 必须列出读不了的文件`);
    assert.match(text, /permission denied/i, `${provider} 的跳过原因要说清是权限`);
  }
  assert.doesNotMatch(textOf(await sizeFacts.collect(scope)), /secret\.ts: 0/, '读不了的文件不许记成 0 个顶层声明');

  // collectFacts 的汇总：范围里读不了的文件单独汇成一条事实，而不是每份事实重复一次。
  const strategy = { id: 'architecture' as const, group: 'structure' as const, label: '架构', whenToUse: '', skill: '', kinds: [], facts: [{ id: 'size', label: '规模' }, { id: 'deps', label: '依赖' }, { id: 'duplicates', label: '重复' }] };
  const { facts } = await collectFacts(strategy, [scope]);
  const combined = facts.filter((fact) => fact.command.includes('读不了的源文件'));
  assert.equal(combined.length, 1, '汇总事实只留一条（dedupeFacts）');
  assert.match(combined[0]!.output, /secret\.ts：.*permission denied/i);
});

test('tests 事实：字符串夹具与注释里的 test(/assert( 不算用例与断言；零断言的测试文件必须报出来', async () => {
  // 真事故：这个插件自己把测试用例代码当字符串存（tester_plan 的 code 字段），每个夹具都在往这份事实里灌
  // `test(`/`assert(` 文本（全仓多报 11 条用例）；一条只在字符串里带 assert( 的零断言测试文件被漏掉。
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'tests-phantom-'));
  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(
    join(root, 'test', 'zero.test.ts'),
    "import test from 'node:test';\nconst planned = \"test('x', () => { assert.ok(true); });\";\n// test('comment case', () => { assert.equal(1, 1); });\ntest('real case', () => { console.log(planned); });\n",
  );
  const facts = await testFacts.collect({ root, repoRoot: root, files: [] });
  const [suite, zeroAssert] = facts.map((fact) => fact.output);

  assert.match(suite!, /test\/zero\.test\.ts: 1 个用例 \/ 0 处断言/, '只有真代码里的那一个用例；断言数为 0');
  assert.doesNotMatch(suite!, /3 个用例/, '字符串与注释里的 test( 不算用例');
  assert.match(zeroAssert!, /test\/zero\.test\.ts: 1 个用例但 0 处断言/, '零断言的测试文件不许漏');
});

test('tests 事实：测试加载了构建产物时，入口可达的源码不算"没有任何测试引用过"', async () => {
  // 真事故：第 3 条事实只从 test/ 的源码 import 出发，`test/e2e-host-apply.test.ts` 加载的是
  // `lib/index.js`——它入口可达的 install.ts / diagnostics.ts 等 7 个文件被列成假线索。
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'tests-bundle-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{ "name": "fixture", "main": "./lib/index.js" }\n');
  writeFileSync(join(root, 'build.mjs'), "const hostOptions = { entryPoints: ['src/index.ts'], outfile: 'lib/index.js' };\nexport default hostOptions;\n");
  writeFileSync(join(root, 'src', 'index.ts'), "import { install } from './install.js';\nexport const main = () => install();\n");
  writeFileSync(join(root, 'src', 'install.ts'), 'export const install = () => 1;\n');
  writeFileSync(join(root, 'src', 'orphan.ts'), 'export const orphan = 1;\n');
  // 测试不 import 源码，只加载构建产物：`e2e-host-apply` 的真实形状。
  writeFileSync(join(root, 'test', 'e2e.test.ts'), "import test from 'node:test';\nconst bundle = new URL('../lib/index.js', import.meta.url);\ntest('e2e', () => {});\n");

  const files = ['src/index.ts', 'src/install.ts', 'src/orphan.ts'].map((name) => join(root, name));
  const facts = await testFacts.collect({ root, repoRoot: root, files });
  const uncovered = facts[2]!.output;

  assert.match(facts[2]!.command, /构建产物入口/, '事实文案要说清用的是哪种方法');
  assert.match(facts[2]!.command, /lib\/index\.js/);
  assert.doesNotMatch(uncovered, /src\/install\.ts/, '经 lib/index.js 入口真跑过的源码不是"没有引用"');
  assert.doesNotMatch(uncovered, /src\/index\.ts/);
  assert.match(uncovered, /src\/orphan\.ts/, '入口不可达的源码仍要列出来');
});

test('duplicates 事实：数字值对象与语句级克隆都要报出来，覆盖范围写在 fact 里', async () => {
  // 真事故：ENTRY 只匹配字符串值，5 个键里 3 个是数字的 `card` 样式对象三条事实全都不提；
  // 也没有语句级克隆检测——"没有重名的导出"很容易被读成"没有重复"。
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'dup-blocks-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  const card = "{ border: '1px solid #ffffff1a', borderRadius: 8, padding: 8, marginTop: 8, background: '#ffffff08' }";
  writeFileSync(join(root, 'src', 'card-a.tsx'), `export const card = ${card} as const;\n`);
  writeFileSync(join(root, 'src', 'card-b.tsx'), `export const inline = ({ item }: any) => <div style={{${card}}>{item}</div>;\n`);
  const clone = [
    'export function normalize__NAME__(input: string) {',
    '  const trimmed = input.trim();',
    '  if (!trimmed) return null;',
    '  const lower = trimmed.toLowerCase();',
    '  const parts = lower.split(",");',
    '  return parts.filter(Boolean);',
    '}',
    '',
  ].join('\n');
  writeFileSync(join(root, 'src', 'clone-a.ts'), clone.replace('__NAME__', 'A'));
  writeFileSync(join(root, 'src', 'clone-b.ts'), clone.replace('__NAME__', 'B'));

  const files = ['card-a.tsx', 'card-b.tsx', 'clone-a.ts', 'clone-b.ts'].map((name) => join(root, 'src', name));
  const facts = await duplicateFacts.collect({ root, repoRoot: root, files });
  const [identical, maps, exportsFact, clones] = facts.map((fact) => fact.output);

  assert.match(facts[1]!.command, /数字/, '覆盖范围要写在命令里（值不只字符串）');
  assert.match(maps!, /\[background, border, borderRadius, marginTop, padding\]/, '数字值对象的键集合要参与比较');
  assert.match(maps!, /card-a\.tsx:\d+[\s\S]*card-b\.tsx:\d+|card-b\.tsx:\d+[\s\S]*card-a\.tsx:\d+/, '逐字相同的 card 对象要成组');
  assert.doesNotMatch(identical!, /card-a/, '两份不是整文件相同');
  assert.match(exportsFact!, /没有重名的导出/);
  assert.match(facts[3]!.command, /连续 6 行/, '语句级克隆的判据要写清楚');
  assert.match(clones!, /clone-a\.ts:\d+[\s\S]*clone-b\.ts:\d+/, '跨文件相同的连续行块要报出来');
  assert.equal(facts.length, 4, 'sha1 / 对象字面量 / 重名导出 / 语句级克隆四条');
});

test('共享源码读取：同一份 SourceAccess 里同一文件只读一次（读过之后文件消失也还在缓存里）', async () => {
  // 真事故：一次默认分派 7 个方向各自 readFileSync，133 个文件被读 1486 次（11.2×）。
  // 共享缓存的验收：第一次读成功后文件从盘上消失，第二次读仍拿得到同样的文本（说明没有重读盘）。
  const { mkdtempSync, writeFileSync, unlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'source-cache-'));
  const file = join(root, 'cached.ts');
  writeFileSync(file, 'export const a = 1;\n');

  const source = createSourceAccess();
  const first = source.read(file);
  assert.ok(first.ok);
  unlinkSync(file);
  const second = source.read(file);
  assert.ok(second.ok, '第二次读走缓存，不该再碰盘');
  assert.equal(second.ok ? second.text : '', 'export const a = 1;\n');
  assert.deepEqual(source.unreadable(), [], '这份文件没有读不了');
  assert.deepEqual(source.relativeDeps(file), [], '剥注释/解析结果同样缓存');
  assert.equal(source.lineOf(file, 0), 1);

  const missing = join(root, 'gone.ts');
  const failed = source.read(missing);
  assert.equal(failed.ok, false);
  assert.deepEqual(source.unreadableOf([missing]).map((item) => item.file), [missing], '读不动的文件要留在 unreadable 里');

  // dedupeFacts：多条"范围里读不了"的汇总句只留一条。
  const facts = [
    { command: 'a', output: 'x' },
    { command: 'a', output: 'x' },
    { command: 'b', output: 'y' },
  ];
  assert.deepEqual(dedupeFacts(facts), [{ command: 'a', output: 'x' }, { command: 'b', output: 'y' }]);
});

