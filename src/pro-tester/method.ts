/**
 * 方法论的**接线**：把它拼进子代理的提示词，并声明结构化回传。
 *
 * 正文本身在 `skill.ts`（那里是唯一的一份）；这里只负责"怎么送到探针手上"。
 * 为了让"两个出口读同一份"这件事一眼可见，下面把正文的构件原样转出——调用方仍然只 import 一个模块。
 */
import { EVIDENCE_DISCIPLINE, TASK_SHAPES, SKILL_BODY, PHASES } from './skill.js';

export { EVIDENCE_DISCIPLINE, QUESTION_CLASSES, TASK_SHAPES, REPORT_OUTLINE, SKILL_BODY, PHASES } from './skill.js';

export function childPrompt(input: {
  runTitle: string;
  scope: string;
  taskLabel: string;
  taskArea: string;
  taskPrompt: string;
  repo?: string;
  /** 提交记录那条路展开出来的具体范围（哪些提交、哪些文件）。 */
  targets?: string;
}): string {
  const lines = [
    `你是这次测试工程里的一个**独立探针**。整次测试叫「${input.runTitle}」，你负责的范围是：${input.taskArea}。`,
    `你的任务：${input.taskLabel}。`,
    '',
    '## 你的具体指令',
    input.taskPrompt.trim(),
    '',
    input.repo ? `仓库：${input.repo}（在这个工作区里跑命令；只读代码不算证据。）` : '在你能访问的工作区里跑命令；只读代码不算证据。',
    ...(input.targets?.trim()
      ? ['', '## 这次要覆盖的提交记录（范围就是它，别自己另挑）', input.targets.trim(), '先看这些改动，再决定跑什么。']
      : []),
    '',
    '## 必须遵守的证据纪律',
    EVIDENCE_DISCIPLINE,
    '',
    '## 输出契约（**必须是这个 JSON，不要加解释性前后文**）',
    '```json',
    JSON.stringify(
      {
        summary: '一句话结论',
        commandsRun: [{ command: '真实跑过的命令', exitCode: 0, output: '观察到的输出（可截断，但要保留关键行）' }],
        findings: [
          {
            title: '哪里、什么现象',
            kind: 'bug | architecture | implementation | duplication | test-gap | risk',
            severity: 'blocker | major | minor | nit',
            area: input.taskArea,
            where: 'path/to/file.ts:123',
            repro: ['复现步骤或命令，按顺序'],
            expected: '期望发生什么',
            observed: '实际观察到什么',
            cause: '根因，落到 file:line 与那句判断',
            fix: '怎么改',
            test: '什么样的测试能抓住它',
            evidenceIndex: 0,
          },
        ],
      },
      null,
      2,
    ),
    '```',
    '`commandsRun` 是你真的执行过的命令；`findings[].evidenceIndex` 指向其中的第几条。',
    '**没有跑过的结论仍然要写，但 `commandsRun` 留空**——宿主会把它记成"仅静态"，不许编一条命令出来。',
  ];
  return lines.join('\n');
}

/** 传给子代理的 JSON Schema（结构化回传，宿主不用解析自由文本）。 */
export const CHILD_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'commandsRun', 'findings'],
  properties: {
    summary: { type: 'string' },
    commandsRun: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['command', 'output'],
        properties: {
          command: { type: 'string' },
          exitCode: { type: 'integer' },
          output: { type: 'string' },
        },
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'kind', 'severity', 'area', 'cause'],
        properties: {
          title: { type: 'string' },
          kind: { type: 'string', enum: ['bug', 'architecture', 'implementation', 'duplication', 'test-gap', 'risk'] },
          severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'nit'] },
          area: { type: 'string' },
          where: { type: 'string' },
          repro: { type: 'array', items: { type: 'string' } },
          expected: { type: 'string' },
          observed: { type: 'string' },
          cause: { type: 'string' },
          fix: { type: 'string' },
          test: { type: 'string' },
          evidenceIndex: { type: 'integer' },
        },
      },
    },
    notes: { type: 'string' },
  },
} as const;
