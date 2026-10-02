/**
 * 方法论的"一份源、两个出口"：skill 正文与子代理提示词读同一份文本。
 *
 * 这条不变量一旦破掉，"我按你的方法测了"就不再可信——所以它值得一组专门的测试。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EVIDENCE_DISCIPLINE, PHASES, QUESTION_CLASSES, SKILL_BODY, TASK_SHAPES } from '../src/pro-tester/method/skill.js';
import { childPrompt, CHILD_OUTPUT_SCHEMA } from '../src/pro-tester/dispatch/prompt.js';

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

test('子代理提示词带着同一套纪律出生（它不可能自己去加载 skill）', () => {
  const prompt = childPrompt({ runTitle: 'T', scope: 'src', taskLabel: 'L', taskArea: 'A', taskPrompt: '去跑', repo: '/r' });
  assert.ok(prompt.includes(EVIDENCE_DISCIPLINE), '提示词里的纪律与 skill 是同一段字符串');
  assert.match(prompt, /去跑/);
  assert.match(prompt, /commandsRun/);
  assert.match(prompt, /evidenceIndex/);
  assert.match(prompt, /仓库：\/r/);
});

test('输出契约是结构化回传：宿主不用解析自由文本', () => {
  const schema = CHILD_OUTPUT_SCHEMA as { required: readonly string[]; properties: Record<string, unknown> };
  assert.deepEqual([...schema.required], ['summary', 'commandsRun', 'findings']);
  assert.ok(schema.properties.findings, 'findings 是契约的一部分');
  assert.ok(schema.properties.commandsRun, 'commandsRun 是契约的一部分');
});
