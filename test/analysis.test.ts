/**
 * analysis 层单测：**客观事实**是怎么采出来的。
 *
 * 这层的价值全在"事实是客观的"：命令要能复算、输出要能引用、失败要如实留下。
 * 所以测试喂真文件、跑真命令，断言事实里的数字与文字——而不是断言"函数被调用过"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeAnalysisFixture } from './helpers/analysis-fixture.js';
import { collectFacts, renderFacts } from '../src/pro-tester/analysis/collect.js';
import { depsFacts } from '../src/pro-tester/analysis/facts/deps.js';
import { patternFacts } from '../src/pro-tester/analysis/facts/patterns.js';
import { duplicateFacts } from '../src/pro-tester/analysis/facts/duplicates.js';
import { sizeFacts } from '../src/pro-tester/analysis/facts/size.js';
import { testFacts } from '../src/pro-tester/analysis/facts/tests.js';
import { FACT_PROVIDERS, STRATEGIES, strategyById, strategyList } from '../src/pro-tester/analysis/registry.js';
import { STRATEGY_IDS } from '../src/pro-tester/domain/strategy.js';
import { scopesOfRun } from '../src/pro-tester/analysis/scope.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { FINDING_KINDS } from '../src/pro-tester/domain/types.js';
import { listFilesUnder } from '../src/pro-tester/analysis/fs.js';

const fixture = makeAnalysisFixture();
const scope = { root: fixture.srcDir, repoRoot: fixture.root, files: listFilesUnder(fixture.srcDir) };
const textOf = (facts: { command: string; output: string }[]) => facts.map((fact) => `${fact.command}\n${fact.output}`).join('\n');

test('scope：paths 展开成文件、repoRoot 从 package.json 认出来', async () => {
  const run = createRun('范围', { paths: [fixture.srcDir] });
  const scopes = scopesOfRun(run);
  assert.equal(scopes.length, 1);
  assert.equal(scopes[0]!.root, fixture.srcDir);
  assert.equal(scopes[0]!.repoRoot, fixture.root, '仓库根要能找到，否则测试清单看不全');
  assert.ok(scopes[0]!.files.includes(fixture.a));
  assert.ok(!scopes[0]!.files.some((file) => file.includes('/test/')), 'paths 只给了 src，测试目录不该被算进来');
});

test('size 事实：真跑 wc -l，行数与顶层声明数都在', async () => {
  const text = textOf(await sizeFacts.collect(scope));
  assert.match(text, /wc -l .*a\.ts/);
  assert.match(text, /copy-of-orphan\.ts/);
  assert.match(text, /顶层声明计数/);
  assert.match(text, /a\.ts: 2/, 'a.ts 有两个顶层声明（a、useB）');
});

test('size 事实：坏符号链接不许让整批事实消失（好文件照统计，跳过的如实说）', async () => {
  // 真事故：范围里有一个坏链接时 `wc` 报错、`readFileSync` 抛 ENOENT，整个 size 事实消失——
  // 好文件的行数也跟着丢（"事实里还有 wc -l 那条吗 = false"）。
  const { mkdtempSync, writeFileSync, symlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'size-dangling-'));
  writeFileSync(join(root, 'good.ts'), 'export const a = 1;\nexport const b = 2;\n');
  symlinkSync(join(root, 'missing.ts'), join(root, 'broken.ts'));

  const facts = await sizeFacts.collect({ root, repoRoot: root, files: [join(root, 'good.ts'), join(root, 'broken.ts')] });
  const text = textOf(facts);
  assert.match(text, /wc -l good\.ts/, '好文件照常统计');
  assert.match(text, /good\.ts: 2/, '顶层声明数也要在');
  assert.match(text, /broken\.ts/, '跳过谁要如实说（不许悄悄少文件）');
  assert.doesNotMatch(text, /wc: broken\.ts/, '坏链接不进 wc 的清单');

  // 文件遍历层同样要把坏链接挡掉：它不该出现在"范围内的源文件"里。
  symlinkSync(join(root, 'missing-2.ts'), join(root, 'broken-2.ts'));
  const listed = listFilesUnder(root);
  assert.ok(!listed.includes(join(root, 'broken-2.ts')), '坏链接不是源文件');
  assert.ok(listed.includes(join(root, 'good.ts')), '好文件不能被误伤');
});

test('deps 事实：边、环、目录汇总都在', async () => {
  const text = textOf(await depsFacts.collect(scope));
  assert.match(text, /a\.ts → b\.ts/);
  assert.match(text, /b\.ts → a\.ts/);
  assert.match(text, /a\.ts → b\.ts → a\.ts/, '互相 import 就是一个环，要报出来');
  assert.match(text, /目录之间的边/);
});

test('duplicates 事实：同键映射（按块）、重名导出、相同文件都找得出来', async () => {
  const facts = await duplicateFacts.collect(scope);
  const text = textOf(facts);
  const maps = facts[1]!.output;
  assert.match(maps, /maps-one\.ts:\d+/, '映射块要带行号（可复算）');
  assert.match(maps, /maps-two\.ts:\d+/);
  assert.match(maps, /\[architecture, bug, duplication, risk\]/, '分叉的那两张类别表必须成组——工具按块分组就是为了它');
  assert.match(maps, /single-one\.ts:\d+[\s\S]*single-two\.ts:\d+/, '写在一行里的映射同样成块');
  assert.match(text, /LABELS/, '重名导出要报出来');
  assert.match(text, /copy-of-orphan\.ts[\s\S]*orphan\.ts|orphan\.ts[\s\S]*copy-of-orphan\.ts/, '内容相同的文件要成组');
});

test('tests 事实：测试清单、零断言、没有任何测试引用的源文件（动态 import 也算引用）', async () => {
  const facts = await testFacts.collect(scope);
  const suite = facts[0]!.output;
  const zeroAssert = facts[1]!.output;
  const uncovered = facts[2]!.output;
  assert.match(suite, /a\.test\.ts: 1 个用例 \/ 1 处断言/);
  assert.match(suite, /empty\.test\.ts: 1 个用例 \/ 0 处断言/);
  assert.match(zeroAssert, /empty\.test\.ts: 1 个用例但 0 处断言/);
  assert.doesNotMatch(uncovered, /(^|\n)a\.ts(\n|$)/, '用 await import() 覆盖的源文件不能被误报成没测试');
  assert.match(uncovered, /(^|\n)orphan\.ts(\n|$)/, '没有测试引用的源文件要列出来（它是线索，不是结论）');
});

test('策略注册表：每个方向的方法论与事实提供方都对得上', () => {
  const ids = strategyList().map((strategy) => strategy.id);
  assert.deepEqual(ids, [...STRATEGY_IDS], '方向清单只有一份：从 domain/strategy.ts 取');
  for (const strategy of strategyList()) {
    assert.ok(strategy.label && strategy.whenToUse && strategy.skill.length > 40, `${strategy.id} 的方法论不能是空的`);
    assert.ok(strategy.kinds.every((kind) => (FINDING_KINDS as readonly string[]).includes(kind)), `${strategy.id} 的 kinds 都必须是合法类别`);
    for (const fact of strategy.facts) assert.ok(FACT_PROVIDERS[fact.id], `${strategy.id} 引用了不存在的事实提供方 ${fact.id}`);
  }
  assert.deepEqual(strategyById('architecture')?.facts.map((fact) => fact.id), ['size', 'deps', 'structure'], '架构方向：规模 + 依赖方向 + 目录结构');
  assert.deepEqual(strategyById('pattern')?.facts.map((fact) => fact.id), ['patterns', 'size'], '设计模式方向：先给这个方向的形状事实，再给规模（提示词预算有限时先给要点）');
  assert.equal(strategyById('implementation')?.facts.length, 0, '实现错误没有现成事实——要探针自己跑出来');
  assert.deepEqual(strategyById('logging')?.facts.map((fact) => fact.id), ['logs'], '可运维性方向：日志与排查链路的事实');
  assert.deepEqual(strategyById('performance')?.facts.map((fact) => fact.id), ['perf', 'size'], '性能方向：形状线索 + 规模（规模决定哪条线索值得看）');
  assert.equal(strategyById('nope'), undefined);
});

test('collect + render：事实按策略采集，渲染成提示词里的一块', async () => {
  const strategy = strategyById('duplication')!;
  const { facts, failed } = await collectFacts(strategy, [scope]);
  assert.equal(failed.length, 0);
  assert.ok(facts.length >= 3);
  const rendered = renderFacts(facts);
  assert.match(rendered, /宿主|pro-tester:facts\/duplicates/);
  assert.ok(rendered.length < 7000, '提示词里的这块要有上限');
});

test('scope：按描述（没有 repo/paths/targets）必须落到工作区根上，别解析成 0 个作用域', async () => {
  // 真事故：`scopesOfRun` 的兜底只认 `run.scope.repo`，于是"按描述"那条路解析出 0 个作用域，
  // 四个方向各"采集了 0 条事实"——看起来像这个仓库没什么可说的。
  const run = createRun('按描述', { paths: [], repo: fixture.root, mode: 'describe', targets: [] });
  const scopes = scopesOfRun(run);
  assert.equal(scopes.length, 1, '有工作区根就该有一个作用域');
  assert.equal(scopes[0]!.root, fixture.root);
  assert.ok(scopes[0]!.files.length > 0, '整个仓库（有界）里的文件要列出来');

  // 走 cwd 兜底：run 里没写 repo 时，用传进来的工作区——不能用宿主进程的 cwd（那是 app 自己的目录）。
  const bare = createRun('什么都没给', { paths: [], mode: 'describe', targets: [] });
  assert.equal(scopesOfRun(bare, fixture.root).length, 1, 'cwd 兜底要生效');
  assert.equal(scopesOfRun(bare, fixture.root)[0]!.root, fixture.root);

  // 路径根本不存在：如实返回空（调用方要记一条"范围没解析出任何文件"），而不是硬造一个作用域。
  assert.equal(scopesOfRun(bare, `${fixture.root}/does-not-exist`).length, 0);
});

test('deps 事实：多行 import、动态 import、副作用 import 都要算边（逐行正则会整条漏掉）', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'deps-multi-'));
  // 多行 import：`from` 在别的行上——这正是逐行正则看不见的那一类。
  writeFileSync(join(root, 'a.ts'), "import {\n  b,\n} from './b.js';\nimport './side-effect.js';\nconst lazy = () => import('./c.js');\n");
  writeFileSync(join(root, 'b.ts'), 'export const b = 1;\n');
  writeFileSync(join(root, 'c.ts'), 'export const c = 2;\n');
  writeFileSync(join(root, 'side-effect.ts'), 'export {};\n');

  const facts = await depsFacts.collect({ root, repoRoot: root, files: ['a.ts', 'b.ts', 'c.ts', 'side-effect.ts'].map((name) => join(root, name)) });
  const text = textOf(facts);
  assert.match(text, /a\.ts → b\.ts/, '多行 import 的边不能丢');
  assert.match(text, /a\.ts → c\.ts/, '动态 import 也算一条边');
  assert.match(text, /a\.ts → side-effect\.ts/, '副作用 import（没有 from）也算');
});

test('deps 事实：边数超过上限必须写明"只列了前 N 条"，不能让它看起来是全部', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'deps-trunc-'));
  const files: string[] = [];
  for (let i = 0; i < 200; i += 1) {
    const name = join(root, `f${i}.ts`);
    writeFileSync(name, `import './f${(i + 1) % 200}.js';\n`);
    files.push(name);
  }
  const facts = await depsFacts.collect({ root, repoRoot: root, files });
  assert.match(textOf(facts), /只列了前 150 条，范围内共 200 条/, '截断要如实标注（探针不能以为这就是全部）');
});

test('tests 事实的三处误报都修掉了：夹具不算测试、`regex.test(` 不算用例、间接引用也算被测试引用过', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'tests-facts-'));
  mkdirSync(join(root, 'test/helpers'), { recursive: true });
  mkdirSync(join(root, 'src/deep'), { recursive: true });
  // 夹具：在 test/ 下，但一个用例都没有——它不是测试，不该出现在"零断言的测试文件"里。
  writeFileSync(join(root, 'test/helpers/fixture.ts'), "export const makeRepo = () => ({ root: '/tmp' });\n");
  // 真测试：里面有 `pattern.test(` 这种成员访问，不能被数成用例；断言只有一个。
  writeFileSync(
    join(root, 'test/real.test.ts'),
    "import { test } from 'node:test';\nimport { a } from '../src/a.js';\nimport { b } from '../src/b.js';\n" +
      "test('有断言的一条', () => {\n  const ok = /x/.test('x');\n  if (!ok) throw new Error('boom');\n  a(); b();\n});\n",
  );
  // 源文件：a.ts 直接被测引用；b.ts 只被 a.ts 引用（间接）——两样都算"被测试引用过"。
  writeFileSync(join(root, 'src/a.ts'), "import { b } from './b.js';\nexport const a = () => b;\n");
  writeFileSync(join(root, 'src/b.ts'), 'export const b = 1;\n');
  // 真正没人引用的那个才会出现在清单里。
  writeFileSync(join(root, 'src/deep/orphan.ts'), 'export const orphan = 1;\n');

  const facts = await testFacts.collect({ root, repoRoot: root, files: [] });
  const [清单, 零断言, 没引用] = facts.map((fact) => fact.output);
  assert.match(清单!, /test\/real\.test\.ts: 1 个用例/, '`/x/.test(` 不算用例：这一条只有 1 个');
  assert.doesNotMatch(清单!, /fixture/, '夹具不是测试文件');
  // 夹具（0 个用例）**不能**被算成"零断言的测试文件"——那正是 5 条全误报的来源；
  // 而真测试里只有 throw、没有 assert/expect 时如实报 0 处断言（这个事实就是给人看这一眼的）。
  assert.doesNotMatch(零断言!, /fixture/, '夹具不是测试文件');
  assert.match(零断言!, /test\/real\.test\.ts: 1 个用例但 0 处断言/);
  assert.doesNotMatch(没引用!, /src\/a\.ts|src\/b\.ts/, '直接与间接引用都要算：a 被测直接引、b 被 a 引');
  assert.match(没引用!, /src\/deep\/orphan\.ts/, '真没人引用的才报出来');
});

test('collect 的两条不变量：采集失败也是事实（exit≠0），而且不阻塞分派', async () => {
  // 一个会炸的提供方：它崩了只损失这一份资料，别的事实照采。
  const boom = { id: 'size', label: '炸掉的提供方', collect: async () => { throw new Error('磁盘满了'); } };
  const ok = { id: 'deps', label: '还好', collect: async () => [{ command: 'echo ok', output: 'ok', exitCode: 0 }] };
  const original = { ...FACT_PROVIDERS };
  FACT_PROVIDERS.size = boom as never;
  FACT_PROVIDERS.deps = ok as never;
  try {
    const result = await collectFacts({ id: 'architecture', label: '架构', whenToUse: '', skill: '', kinds: [], facts: [{ id: 'size', label: '炸' }, { id: 'deps', label: '好' }] }, [scope]);
    const failedFact = result.facts.find((fact) => fact.exitCode === 1);
    assert.ok(failedFact, '采集失败要作为一条 exit≠0 的事实留下来——探针得知道"这份资料没拿到"');
    assert.match(failedFact!.output, /磁盘满了/);
    assert.deepEqual(result.failed.map((item) => item.provider), ['size'], '失败的提供方也要如实列出来');
    assert.ok(result.facts.some((fact) => fact.command === 'echo ok'), '一个提供方崩了不影响另一个');
  } finally {
    Object.assign(FACT_PROVIDERS, original);
  }
});

