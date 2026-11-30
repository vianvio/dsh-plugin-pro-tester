/**
 * 「一条发现」和「一条证据」渲染成 Markdown 块。
 *
 * 从 `markdown.ts` 拆出来的是**两块会长的渲染**（发现的字段一直在加：复现步骤、根因、用例、
 * 证据折叠），而报告抬头与小节编排是另一件事。拆开，别堆着：一件事一个文件比一个文件装十件事好读。
 */
import { fence } from '../method/text.js';
import { kindLabel, severityLabel } from '../domain/finding.js';
import { caseOutcomeLabel, caseOutcomeNote, caseOutcomeOf, isRunnable } from '../domain/case.js';
import { redactSecrets } from '../domain/redact.js';
import { EVIDENCE_STRENGTH_LABEL, evidenceLevelLabel } from '../domain/evidence.js';
import { ABBREVIATED_COMMAND_NOTE, isAbbreviatedCommand } from '../domain/temp-files.js';
import type { Evidence, Finding } from '../domain/types.js';

/**
 * 一条证据的**唯一出口**：命令 / 输出 / 落点先过抹除，谁渲染谁调它。
 *
 * 为什么是这里：归档时抹过一遍（`persistence/mutations.ts`），但旧 run 是在那道防线之前存下来的
 * （真发现：token 原样出现在导出 Markdown 的**证据附录**里——那条路径没走这个出口，等于只抹了一半）。
 * 报告是会被转发的交付物，所以渲染侧的所有证据文本都从这里出去，别处不许直接读 `item.output`。
 */
export function redactedEvidence(item: Evidence): Evidence {
  return { ...item, command: redactSecrets(item.command), output: redactSecrets(item.output), cwd: item.cwd ? redactSecrets(item.cwd) : item.cwd };
}

export function evidenceBlock(evidence: Evidence[]): string[] {
  const lines: string[] = [];
  for (const raw of evidence) {
    const item = redactedEvidence(raw);
    lines.push(`**\`${item.command || '(没有命令)'}\`**${item.exitCode === undefined ? '' : ` → exit ${item.exitCode}`}${item.cwd ? `（在 \`${item.cwd}\`）` : ''}`);
    // 缩写的命令复跑不了：报告里当场说清，别让它冒充"照着能复现"的证据。
    if (isAbbreviatedCommand(item.command)) lines.push(`> ⚠️ ${ABBREVIATED_COMMAND_NOTE}`);
    lines.push(fence(item.output || '(无输出)', 'text'));
    if (item.truncated) lines.push('> 输出被截断过：完整输出请重跑上面的命令。');
  }
  return lines;
}

export function findingBlock(finding: Finding, evidence: Evidence[], index: number): string[] {
  const lines: string[] = [];
  const where = finding.where ? ` · \`${redactSecrets(finding.where)}\`` : '';
  const strength = finding.evidenceStrength && finding.evidenceLevel === 'verified'
    ? `（${EVIDENCE_STRENGTH_LABEL[finding.evidenceStrength]}）`
    : '';
  lines.push(`### ${index}. [${severityLabel(finding.severity)}] ${redactSecrets(finding.title)}`);
  lines.push(`*类别*：${kindLabel(finding.kind)} · *区域*：${redactSecrets(finding.area)}${where} · *证据*：${evidenceLevelLabel(finding.evidenceLevel)}${strength}`);
  if (finding.gateNotes?.length) {
    lines.push('', `> ⚠️ 确定性核验提示：${finding.gateNotes.map(redactSecrets).join('；')}`);
  }
  if (finding.relatedFindingIds?.length) {
    lines.push('', `*关联发现（同文件相近位置）*：${finding.relatedFindingIds.join('、')}`);
  }
  if (finding.repro.length) {
    lines.push('', '**复现**：');
    finding.repro.forEach((step, order) => lines.push(`${order + 1}. ${redactSecrets(step)}`));
  }
  if (finding.expected) lines.push('', `**期望**：${redactSecrets(finding.expected)}`);
  if (finding.observed) lines.push('', `**实际**：${redactSecrets(finding.observed)}`);
  lines.push('', `**根因**：${redactSecrets(finding.cause)}`);
  if (finding.fix) lines.push('', `**改法**：${redactSecrets(finding.fix)}`);
  if (finding.test) lines.push('', `**能抓住它的测试**：${redactSecrets(finding.test)}`);
  // 用例（可执行）：报告交付出去的是"照着能跑"的东西，不是一句"建议加个测试"。
  const item = finding.case;
  if (item && isRunnable(item)) {
    const last = item.run;
    const caseWhere = item.target ? ` · \`${redactSecrets(item.target)}\`` : '';
    const command = item.command ? ` · \`${redactSecrets(item.command)}\`` : '';
    // 判词取 `caseOutcomeOf`（超时 / 没跑起来**不是**"现象被抓住"）：这里不许再看 exitCode 自己判。
    const outcome = caseOutcomeOf(last);
    const ran = outcome ? ` · 最近一次：${caseOutcomeLabel(outcome)}${outcome === 'caught' || outcome === 'passed' ? `（exit ${last?.exitCode}）` : ''} —— ${caseOutcomeNote(outcome)}` : ' · 尚未跑过';
    lines.push('', `**用例（可执行）**${caseWhere}${command}${ran}：`);
    lines.push(fence(redactSecrets(item.code), 'ts'));
  } else {
    lines.push('', '**用例**：这条没有可执行用例（只有一句话）——能写成用例的请补上，跑不出来的结论可信度不一样。');
  }
  const own = evidence.filter((item) => finding.evidenceIds.includes(item.id));
  if (own.length) {
    lines.push('', '<details><summary>证据（命令与输出）</summary>', '');
    lines.push(...evidenceBlock(own));
    lines.push('', '</details>');
  }
  return lines;
}
