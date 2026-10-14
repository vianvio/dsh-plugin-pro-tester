/**
 * 方法论的"一份源、两个出口"：skill 正文与子代理提示词读同一份文本。
 *
 * 这条不变量一旦破掉，"我按你的方法测了"就不再可信——所以它值得一组专门的测试。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { CASE_DISCIPLINE, EVIDENCE_DISCIPLINE, QUESTION_CLASSES, SKILL_BODY, TASK_SHAPES } from '../src/pro-tester/method/skill.js';
import { PHASES } from '../src/pro-tester/domain/run.js';
import { childPrompt, CHILD_OUTPUT_SCHEMA } from '../src/pro-tester/dispatch/prompt.js';
import { contractCheckRecipe } from '../src/pro-tester/method/contract-check.js';
import { STRATEGY_SKILLS } from '../src/pro-tester/method/strategies.js';
import { STRATEGY_META_LIST } from '../src/pro-tester/domain/strategy.js';
import { CASE_SCHEMA } from '../src/pro-tester/dispatch/schema.js';
import { MAX_FILE_BYTES } from '../src/pro-tester/analysis/fs.js';
import { testWebRecipe } from './helpers/web-recipe.js';

test('skill 正文由构件拼成：纪律、问题类、任务形态、工作流都在里面', () => {
  assert.ok(SKILL_BODY.includes(EVIDENCE_DISCIPLINE), '纪律必须是正文的一部分');
  assert.ok(SKILL_BODY.includes(QUESTION_CLASSES), '要回答的问题必须是正文的一部分');
  assert.ok(SKILL_BODY.includes(TASK_SHAPES), '任务形态必须是正文的一部分');
  for (const phase of PHASES) {
    assert.ok(phase.id && phase.label && phase.hint, `阶段 ${phase.id} 要有名字与提示`);
  }
  assert.deepEqual(PHASES.map((phase) => phase.id), ['scout', 'dispatch', 'verify', 'report']);
  assert.match(SKILL_BODY, /没有跑过的，不叫发现，叫怀疑/);
  assert.match(SKILL_BODY, /tester_dispatch/);
  assert.match(SKILL_BODY, /未验证的怀疑/);
  assert.match(SKILL_BODY, /抽象分层/);
});

/** 测试里的自校正文：**故意用无路径那支**（本机可能没有校验器；测试不该依赖磁盘布局）。 */
const testContractCheck = (): string => contractCheckRecipe({ resultPath: '/tmp/draft.json', kind: 'probe' });

test('子代理提示词带着同一套纪律出生（它不可能自己去加载 skill）', () => {
  const prompt = childPrompt({ runTitle: 'T', scope: 'src', taskLabel: 'L', taskArea: 'A', taskPrompt: '去跑', repo: '/r' }, testWebRecipe(), testContractCheck(), '/tmp/draft.json');
  assert.ok(prompt.includes(EVIDENCE_DISCIPLINE), '提示词里的纪律与 skill 是同一段字符串');
  assert.match(prompt, /去跑/);
  assert.match(prompt, /commandsRun/);
  assert.match(prompt, /evidenceIndex/);
  assert.match(prompt, /仓库：\/r/);
});

test('探针提示词带读取边界：体量上限写进纪律，而且那个数与 fs.ts 的判据是同一个', () => {
  // 插件自己的读盘路径由 `MAX_FILE_BYTES` 挡住了（`analysis/fs.ts`），但探针是用**平台的文件工具**读的
  // ——那条路插件拦不到，只能靠纪律，所以边界必须进提示词（2026-10-14 的 OOM 就是这么来的）。
  const prompt = childPrompt({ runTitle: 'T', scope: 'src', taskLabel: 'L', taskArea: 'A', taskPrompt: '去跑', repo: '/r' }, testWebRecipe(), testContractCheck(), '/tmp/draft.json');
  assert.match(prompt, /读取边界/, '边界要以独立小节出现（不是散落一句）');
  assert.match(prompt, /在同一个进程里/, '要说清"为什么是硬的"——不然它只是一句建议');
  assert.match(prompt, /不要 cat/, '要给出具体禁止的动作，不是抽象地说"注意体量"');

  // **数字只有一个家**：提示词里那个值必须等于 fs.ts 的判据，两边各写一个数迟早会分叉。
  const mb = MAX_FILE_BYTES / 1048576;
  assert.ok(prompt.includes(`超过 ${mb} MB 的文件一律不要读`), `提示词里的体量上限要来自 MAX_FILE_BYTES（期望「超过 ${mb} MB」）`);
});

test('输出契约是结构化回传：宿主不用解析自由文本', () => {
  const schema = CHILD_OUTPUT_SCHEMA as { required: readonly string[]; properties: Record<string, unknown> };
  assert.deepEqual([...schema.required], ['summary', 'commandsRun', 'findings']);
  assert.ok(schema.properties.findings, 'findings 是契约的一部分');
  assert.ok(schema.properties.commandsRun, 'commandsRun 是契约的一部分');
});

test('"用用例证明"是七个方向共有的纪律：skill、提示词、输出契约三处都在，而且各方向都说清了"用例长什么样"', () => {
  // 真反馈的原文："每一个方向都应该尽可能写出测试用例，而不只是描述，用真实的用例证明问题确实存在。"
  // 所以它不是某个方向的私货：纪律进 skill 正文、进每个探针的提示词、进子代理的输出契约（带 `case` 字段），
  // 而每个方向的 skill 文本里都要回答"我这个方向的用例长什么样"——
  // 纯结构判断（职责放错层、重复实现）写不出断言的，允许如实说明；但**不许沉默**。
  assert.ok(EVIDENCE_DISCIPLINE.includes(CASE_DISCIPLINE), '用例纪律是证据纪律的一部分（skill 正文里也就有了）');
  assert.ok(SKILL_BODY.includes(CASE_DISCIPLINE));
  const prompt = childPrompt({ runTitle: 'T', scope: 'src', taskLabel: 'L', taskArea: 'A', taskPrompt: '去跑', repo: '/r' }, testWebRecipe(), testContractCheck(), '/tmp/draft.json');
  assert.ok(prompt.includes(CASE_DISCIPLINE), '探针不可能自己去加载 skill——纪律要跟着提示词一起出生');
  assert.ok(prompt.includes('case'), '提示词的例子与契约里都要有 case');

  const missing = STRATEGY_META_LIST.filter((strategy) => !STRATEGY_SKILLS[strategy.id].skill.includes('用例长什么样'));
  assert.deepEqual(missing.map((strategy) => strategy.id), [], '每个方向都要给出"用例长什么样"（含"这种情况写不出用例"的诚实出口）');
  for (const strategy of STRATEGY_META_LIST) assert.ok(STRATEGY_SKILLS[strategy.id].skill.length > 200, `${strategy.id} 的 skill 文本太薄`);

  const findings = (CHILD_OUTPUT_SCHEMA as { properties: { findings: { items: { properties: Record<string, unknown> } } } }).properties.findings;
  assert.ok(findings.items.properties.case, '探针回传的每条发现都能带 case');
  assert.deepEqual([...(CASE_SCHEMA as { required: readonly string[] }).required], ['code'], '用例的最小要求是代码（落点与命令有默认值）');
});
