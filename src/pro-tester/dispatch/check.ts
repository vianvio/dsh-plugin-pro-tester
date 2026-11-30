/**
 * 复核任务：**只回答"这条待检查项还在不在"**。
 *
 * 与探针的区别是契约：探针输出 findings，复核的输出里**没有这个字段**——它只能给
 * `fixed | unfixed | unclear | obsolete` 四种结论。这样"校验完成情况"就不会顺手带出第二个问题清单，
 * 复核的可信度也因此高：它只做一件事。
 *
 * 第四种（`obsolete`，场景已变）是给"修复之后原判据本身没了"准备的：代码被重构、文件被删、接口换掉——
 * 按原样复核已经无从谈起。它不是新问题、不是"懒得跑"，而是对**同一条**待检查项的演化结论：
 * 必须有命令证明原判据不存在，且**不许**顺手评审新代码。
 *
 * 复核的依据是**当时的证据**（那条发现归档的命令与输出）——照着重新跑一遍，看现象是否还在。
 */
import { commandBlock } from '../method/text.js';
import { COMMANDS_SCHEMA, JSON_DELIVERY_DISCIPLINE, resultFileContract } from './schema.js';
import { describeScope } from '../domain/scope.js';
import type { DispatchTaskInput } from './seam.js';
import { deliverPathFor } from './self-check.js';
import { CHECK_VERDICTS, type Evidence, type Finding, type Run } from '../domain/types.js';

const MAX_EVIDENCE_CHARS = 900;


/** 当时那条发现的证据：命令 + 输出（截断）。复核就是照着它再跑一遍。 */
export function renderCheckEvidence(evidence: Evidence[]): string[] {
  if (!evidence.length) return ['（这条发现没有归档证据：当时只读过代码。复核时请自己找到可执行的检查方式。）'];
  return evidence.map((item, index) => {
    const output = item.output.length > MAX_EVIDENCE_CHARS ? `${item.output.slice(0, MAX_EVIDENCE_CHARS)}\n…（截断）` : item.output;
    return commandBlock({ index, command: item.command, output, ...(item.exitCode === undefined ? {} : { exitCode: item.exitCode }) });
  });
}

export function checkPrompt(input: { runTitle: string; scope: string; finding: Finding; evidence: string[]; contractCheck?: string; resultPath?: string }): string {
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
    '- `status` 只能是 `fixed`（现象不再出现）| `unfixed`（仍然出现）| `unclear`（拿不准，比如命令跑不起来）| `obsolete`（原场景已变，见下）；',
    '- 说 `fixed` / `unfixed` / `obsolete` 都必须带上你跑的命令与真实输出；拿不准就写 `unclear`，不要猜。',
    '- **原判据可能已经变了**：修复/重构之后，当时的位置、文件、接口可能已经不存在。如果你能用命令证明',
    '  "原来的判据/位置没有了"（文件被删、符号被改名、接口整体换掉），就选 `obsolete`，并在 note 里写清',
    '  "原来的什么不存在了、现在是什么形状"——具体到**新的位置 / 名字 / 接口**（改名了写明改成什么）。',
    '  这句说明会被带去「开始修复」：修的人只有它，才能按新场景判断这条问题是否还在。',
    '  **不要**趁机评审新代码、不要提出新问题——你只回答这一条。',
    '- `obsolete` 不是逃生门：只是命令跑不起来 / 没看懂，写 `unclear`；现象还在写 `unfixed`；现象消失写 `fixed`。',
    '',
    '## 输出契约（必须是这个 JSON，不要加解释性前后文）',
    '```json',
    JSON.stringify(
      {
        findingId: finding.id,
        status: 'fixed | unfixed | unclear | obsolete',
        note: '一句话说明为什么是这个结论',
        commandsRun: [{ command: '重新跑的命令', exitCode: 0, output: '它真实的输出' }],
      },
      null,
      2,
    ),
    '```',
    '',
    // 交付契约：与探针同一份（复核的结果同样写文件、参数只回 resultFile + 最小必填占位）。
    ...(input.resultPath ? [resultFileContract('check', input.resultPath, finding.id), ''] : []),
    // 交回纪律：复核的 JSON 比探针小得多，但"没转义的双引号"是同一个坑（见 schema.ts 的说明）。
    JSON_DELIVERY_DISCIPLINE,
    // 自校那一步：复核同样要先写成文件校一遍再交回。
    ...(input.contractCheck ? ['', input.contractCheck] : []),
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
    // 取值清单取 domain 那一份：契约与标签表、读盘守卫是同一份名单（加一个状态不会只改一处）。
    status: { type: 'string', enum: CHECK_VERDICTS },
    note: { type: 'string' },
    /** 结果写在哪（首选交付方式；宿主先按它读盘，见 `dispatch/schema.ts` 的 `RESULT_FILE_CONTRACT`）。 */
    resultFile: { type: 'string' },
    commandsRun: COMMANDS_SCHEMA,
  },
} as const;

/** 把待复核的发现 id 列表展开成复核任务；不存在的 id 如实返回，不静默丢掉。 */
export function buildCheckTasks(run: Run, findingIds: string[], contractCheckFor?: (finding: Finding) => string): { tasks: DispatchTaskInput[]; unknown: string[] } {
  const tasks: DispatchTaskInput[] = [];
  const unknown: string[] = [];
  for (const findingId of findingIds) {
    const finding = run.findings.find((item) => item.id === findingId);
    if (!finding) {
      unknown.push(findingId);
      continue;
    }
    const contractCheck = contractCheckFor?.(finding);
    // 交付路径从**同一段契约正文**里取（`deliverPathFor` 的判据）：提示词说写哪、回收读哪，是同一条。
    const resultPath = deliverPathFor(run, contractCheck);
    tasks.push({
      label: `复核：${finding.title.slice(0, 36)}`,
      area: finding.where ?? finding.area,
      prompt: checkPrompt({
        runTitle: run.title,
        scope: describeScope(run.scope),
        finding,
        evidence: renderCheckEvidence(run.evidence.filter((item) => finding.evidenceIds.includes(item.id))),
        ...(contractCheck === undefined ? {} : { contractCheck }),
        ...(resultPath === undefined ? {} : { resultPath }),
      }),
      checkOf: finding.id,
    });
  }
  return { tasks, unknown };
}
