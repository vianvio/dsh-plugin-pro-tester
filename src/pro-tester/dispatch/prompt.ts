/**
 * 子代理的提示词与输出契约。
 *
 * 为什么提示词要带上整份纪律：子代理是**全新会话**，没有父会话的上下文，也不可能自己去加载
 * skill。它必须带着纪律出生——否则它会像任何一次普通的代码阅读一样，写出一堆"可能有风险"。
 *
 * 这也是方法论"一份源、两个出口"的第二个出口：正文在 `method/skill.ts`，这里只是把它
 * 拼进提示词。两处共用同一个字符串，因此不会分叉。
 */
import { EVIDENCE_DISCIPLINE } from '../method/skill.js';

export function childPrompt(input: {
  runTitle: string;
  scope: string;
  taskLabel: string;
  taskArea: string;
  taskPrompt: string;
  repo?: string;
  /** 提交记录那条路展开出来的具体范围（哪些提交、哪些文件）。 */
  targets?: string;
  /** 这次要验证的声称（系统**说**它做了什么）——实现错误方向靠它选目标。 */
  claim?: string;
  /** 这个探针用的分析策略：方向名 + 该方向的方法论（`method/strategies.ts`）。 */
  strategy?: { label: string; skill: string };
  /** 宿主采集好的客观事实（命令 + 输出），是参考信息而不是结论。 */
  facts?: string;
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
    ...(input.claim?.trim() ? ['', `## 这次要验证的声称：${input.claim.trim()}`, '把这条声称改写成一条可执行的断言，再去跑它。'] : []),
    ...(input.strategy
      ? ['', `## 你的分析策略：${input.strategy.label}`, input.strategy.skill, '', '先按策略把事实读透，再下结论；**事实是参考信息，不是结论**——要引用它，也要指出它照不出来的部分。']
      : []),
    ...(input.facts?.trim()
      ? ['', '## 宿主已经采集的客观事实（命令 + 真实输出；可以直接引用，也可以自己再跑命令验证）', input.facts.trim()]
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
