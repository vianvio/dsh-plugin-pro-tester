/**
 * 待检查项：把**所有问题**变成一份可操作的清单，并跟踪它们的复核结果。
 *
 * 与"发现"的关系：发现是证据与结论（报告里那份，不许动）；待检查项是**行动视图**——
 * 同样的条目，加上"待检查 / 已修复 / 仍未修复 / 说不清"的状态，用户可以手动删除不想跟踪的，
 * 也可以在修复后用「校验完成情况」复核。
 *
 * 两条纪律：
 *
 * * 删除只影响清单（`dismissed`），**不删发现**：报告与证据保持完整，删掉的只是"不再跟踪"；
 * * 复核只回答"这条还在不在"（`fixed | unfixed | unclear`），**不产生新发现**。
 */
import { compareFindings } from './finding.js';
import type { CheckResult, CheckStatus, Finding, Run } from './types.js';

/** 清单里一条：发现 + 它的复核状态。`open` = 还没复核过。 */
export interface CheckItem {
  finding: Finding;
  /** `open` 表示还没复核；其余是最近一次复核的结论。 */
  status: CheckStatus | 'open';
  result?: CheckResult;
}

const LABEL: Record<CheckStatus | 'open', string> = {
  open: '待检查',
  fixed: '已修复',
  unfixed: '仍未修复',
  unclear: '说不清',
};

export function checkStatusLabel(status: CheckStatus | 'open'): string {
  return LABEL[status] ?? status;
}

/** 一条发现当前该显示成什么状态：有复核结果用结果，没有就是待检查。 */
export function checkItemOf(run: Run, finding: Finding): CheckItem {
  const result = run.checklist?.results?.[finding.id];
  return result ? { finding, status: result.status, result } : { finding, status: 'open' };
}

/**
 * 待检查清单：**按主次排序**（与报告同一套 `compareFindings`），排除已删除的。
 *
 * 顺序很重要：清单的第一条就是最该先修的（阻塞 → 已验证 → 更早发现）。
 */
export function checklistOf(run: Run): CheckItem[] {
  const dismissed = new Set(run.checklist?.dismissed ?? []);
  return run.findings
    .filter((finding) => !dismissed.has(finding.id))
    .sort(compareFindings)
    .map((finding) => checkItemOf(run, finding));
}

/** 还没复核的条目（「校验完成情况」默认复核这些）。 */
export function openChecks(run: Run): CheckItem[] {
  return checklistOf(run).filter((item) => item.status === 'open');
}

export interface ChecklistStats {
  total: number;
  dismissed: number;
  open: number;
  fixed: number;
  unfixed: number;
  unclear: number;
  /** 最近一次复核时间。 */
  checkedAt?: number;
}

export function checklistStats(run: Run): ChecklistStats {
  const items = checklistOf(run);
  const stats: ChecklistStats = {
    total: items.length,
    dismissed: run.checklist?.dismissed?.length ?? 0,
    open: 0,
    fixed: 0,
    unfixed: 0,
    unclear: 0,
    ...(run.checklist?.checkedAt ? { checkedAt: run.checklist.checkedAt } : {}),
  };
  for (const item of items) {
    if (item.status === 'open') stats.open += 1;
    else if (item.status === 'fixed') stats.fixed += 1;
    else if (item.status === 'unfixed') stats.unfixed += 1;
    else stats.unclear += 1;
  }
  return stats;
}

/**
 * 「开始修复」要投出去的消息。
 *
 * 只包含待检查（`open`）与仍未修复（`unfixed`）的条目——已修复的不再打扰。
 * 有上限：消息会进会话的持久记录，它是**工单**，不是报告的副本。
 */
export function fixRequestText(run: Run, limit = 40): string {
  const items = checklistOf(run).filter((item) => item.status === 'open' || item.status === 'unfixed');
  const lines = items.slice(0, limit).map((item, index) => {
    const finding = item.finding;
    const parts = [
      `${index + 1}. [${finding.severity}] ${finding.title}`,
      finding.where ? `   位置：${finding.where}` : '',
      `   根因：${finding.cause}`,
      finding.repro.length ? `   复现：${finding.repro.join(' / ')}` : '',
      finding.expected ? `   期望：${finding.expected}` : '',
      finding.observed ? `   实际：${finding.observed}` : '',
    ];
    return parts.filter(Boolean).join('\n');
  });
  return [
    `【测试工程】「${run.title}」有 ${items.length} 条待检查项（按主次排序${items.length > limit ? `，这里列出前 ${limit} 条` : ''}）：`,
    '',
    ...lines,
    '',
    '请逐条修复。**修完不要自己宣布通过**——复核由「校验完成情况」按上面这些复现重新跑一遍，只回答每条还在不在。',
  ].join('\n');
}
