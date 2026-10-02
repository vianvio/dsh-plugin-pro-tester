/**
 * 复核任务：**只回答"这条待检查项还在不在"**。
 *
 * 与探针的区别是契约：探针输出 findings，复核的输出里**没有这个字段**——它只能给
 * `fixed | unfixed | unclear` 三种结论。这样"校验完成情况"就不会顺手带出第二个问题清单，
 * 复核的可信度也因此高：它只做一件事。
 *
 * 复核的依据是**当时的证据**（那条发现归档的命令与输出）——照着重新跑一遍，看现象是否还在。
 */
import { describeScope } from '../domain/run.js';
import type { DispatchTaskInput } from './seam.js';
import type { Evidence, Finding, Run } from '../domain/types.js';

const MAX_EVIDENCE_CHARS = 900;

const fence = (text: string): string => {
  const longest = Math.max(3, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length + 1));
  const barrier = '`'.repeat(longest);
  return `${barrier}\n${text}\n${barrier}`;
};

/** 当时那条发现的证据：命令 + 输出（截断）。复核就是照着它再跑一遍。 */
export function renderCheckEvidence(evidence: Evidence[]): string[] {
  if (!evidence.length) return ['（这条发现没有归档证据：当时只读过代码。复核时请自己找到可执行的检查方式。）'];
  return evidence.map((item, index) => {
    const output = item.output.length > MAX_EVIDENCE_CHARS ? `${item.output.slice(0, MAX_EVIDENCE_CHARS)}\n…（截断）` : item.output;
    return `### ${index + 1}. \`${item.command || '(没有命令)'}\`${item.exitCode === undefined ? '' : ` → exit ${item.exitCode}`}\n${fence(output)}`;
  });
}

export function checkPrompt(input: { runTitle: string; scope: string; finding: Finding; evidence: string[] }): string {
  const finding = input.finding;
  return [
    `你在做一次**复核**：测试「${input.runTitle}」里的一条待检查项，只回答它**现在还成不成立**。`,
    `范围：${input.scope}`,
    '',
    '## 待检查项',
    `- 标题：${finding.title}`,
    `- 类别 / 严重度：${finding.kind} / ${finding.severity}`,
    finding.where ? `- 位置：${finding.where}` : '',
    `- 当时的根因判断：${finding.cause}`,
    finding.expected ? `- 期望：${finding.expected}` : '',
    finding.observed ? `- 当时观察到的：${finding.observed}` : '',
    finding.repro.length ? `- 复现步骤：${finding.repro.join(' / ')}` : '',
    '',
    '## 当时的证据（照着它重新跑一遍）',
    ...input.evidence,
    '',
    '## 规矩',
    '- **只回答这一条**：重新执行那个复现（或等价的检查），看现象是否还出现；',
    '- **不要提出新问题、不要写 findings**——你的输出契约里没有那样的字段；',
    '- `status` 只能是 `fixed`（现象不再出现）| `unfixed`（仍然出现）| `unclear`（拿不准，比如命令跑不起来）；',
    '- 说 `fixed` / `unfixed` 必须带上你跑的命令与真实输出；拿不准就写 `unclear`，不要猜。',
    '',
    '## 输出契约（必须是这个 JSON，不要加解释性前后文）',
    '```json',
    JSON.stringify(
      {
        findingId: finding.id,
        status: 'fixed | unfixed | unclear',
        note: '一句话说明为什么是这个结论',
        commandsRun: [{ command: '重新跑的命令', exitCode: 0, output: '它真实的输出' }],
      },
      null,
      2,
    ),
    '```',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 复核的结构化回传契约：**封闭**——只有结论、说明与命令，没有 findings。 */
export const CHECK_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['findingId', 'status', 'commandsRun'],
  properties: {
    findingId: { type: 'string' },
    status: { type: 'string', enum: ['fixed', 'unfixed', 'unclear'] },
    note: { type: 'string' },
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
  },
} as const;

/** 把待复核的发现 id 列表展开成复核任务；不存在的 id 如实返回，不静默丢掉。 */
export function buildCheckTasks(run: Run, findingIds: string[]): { tasks: DispatchTaskInput[]; unknown: string[] } {
  const tasks: DispatchTaskInput[] = [];
  const unknown: string[] = [];
  for (const findingId of findingIds) {
    const finding = run.findings.find((item) => item.id === findingId);
    if (!finding) {
      unknown.push(findingId);
      continue;
    }
    tasks.push({
      label: `复核：${finding.title.slice(0, 36)}`,
      area: finding.where ?? finding.area,
      prompt: checkPrompt({
        runTitle: run.title,
        scope: describeScope(run.scope),
        finding,
        evidence: renderCheckEvidence(run.evidence.filter((item) => finding.evidenceIds.includes(item.id))),
      }),
      checkOf: finding.id,
    });
  }
  return { tasks, unknown };
}
