/**
 * 待检查项：把**所有问题**变成一份可操作的清单，并跟踪它们的复核结果。
 *
 * 与"发现"的关系：发现是证据与结论（报告里那份，不许动）；待检查项是**行动视图**——
 * 同样的条目，加上"待检查 / 已修复 / 仍未修复 / 说不清 / 场景已变"的状态，用户可以手动删除不想跟踪的，
 * 也可以在修复后用「校验完成情况」复核。
 *
 * 两条纪律：
 *
 * * 删除只影响清单（`dismissed`），**不删发现**：报告与证据保持完整，删掉的只是"不再跟踪"；
 * * 复核只回答"这条还在不在"（`fixed | unfixed | unclear | obsolete`），**不产生新发现**；
 *   修复后原判据可能已被重构掉——`obsolete` 是对同一条的演化结论，不是第二份问题清单。
 */
import { compareFindings } from './finding.js';
import { isTaskActive, taskFailed } from './run.js';
import type { CheckResult, CheckStatus, Finding, Run, Task } from './types.js';

/** 清单里一条：发现 + 它的复核状态。`open` = 还没复核过。 */
export interface CheckItem {
  finding: Finding;
  /** `open` 表示还没复核；其余是最近一次复核的结论。 */
  status: CheckStatus | 'open';
  result?: CheckResult;
  /**
   * 这一条**正在核验**：复核任务已经派出、还没落定（`queued` / `running`）。
   *
   * 面板拿它在**每一条记录**上显示 loading——复核是分钟级的后台活，"这批派出去了"不等于"这条在验"，
   * 人要能一眼看见具体哪几条在跑，而不是只能去「过程」里数那几个大任务。
   */
  checking?: boolean;
  /**
   * 最近一次复核**没跑成**：复核任务自己挂了/中止了（模型或桥接拒绝、额度不足、驱动报错），
   * 或者没按契约回结构化结果——所以**没拿到任何新结论**。
   *
   * 它与四种结论（`fixed / unfixed / unclear / obsolete`）是两回事：那四种是"验过了"，这一种是"没验成"。
   * 有它就不会把"派出去过"误读成"验过了"；`result` 还在的话，面板显示的仍是更早那次的结论。
   */
  checkFailed?: boolean;
  /**
   * 那次没跑成的**原因**（任务的 `error`）：面板直接把它摆在卡片上——"去「过程」看"等于让人自己找。
   * 里面有子会话 id，想深挖的人顺着它去看子会话日志。
   */
  checkError?: string;
  /** 正在跑（或最近跑挂）的那次复核任务的 id：面板要指得出来是哪一次。 */
  checkTaskId?: string;
}

const LABEL: Record<CheckStatus | 'open', string> = {
  open: '待检查',
  fixed: '已修复',
  unfixed: '仍未修复',
  unclear: '说不清',
  // 修复之后原判据/位置可能已经不存在（重构、接口换掉、文件删了）——复核要能如实说"场景已变"。
  obsolete: '场景已变',
};

export function checkStatusLabel(status: CheckStatus | 'open'): string {
  return LABEL[status] ?? status;
}

/** 一条发现**最近一次**复核任务：`run.tasks` 是只追加的，最后一条就是最近那次。 */
function latestCheckTask(run: Run, findingId: string): Task | undefined {
  for (let index = run.tasks.length - 1; index >= 0; index -= 1) {
    const task = run.tasks[index]!;
    if (task.checkOf === findingId) return task;
  }
  return undefined;
}

/**
 * 一条发现当前该显示成什么状态：有复核结果用结果，没有就是待检查；
 * 另外带上"正在核验 / 这次没验成"——面板的逐条 loading 读的就是这里（不许各处自己推）。
 */
export function checkItemOf(run: Run, finding: Finding): CheckItem {
  const result = run.checklist?.results?.[finding.id];
  const latest = latestCheckTask(run, finding.id);
  const checking = Boolean(latest && isTaskActive(latest));
  // 复核任务自己挂了：**这一轮没验成**（与"验过了但拿不准"的 unclear 是两回事）。
  // 有更早的结论时也照样标出来——否则卡片会静默显示旧结论，看着像"这次验过、结论没变"。
  const checkFailed = !checking && latest !== undefined && taskFailed(latest);
  return {
    finding,
    ...(result ? { status: result.status, result } : { status: 'open' }),
    ...(checking ? { checking: true } : {}),
    ...(checkFailed ? { checkFailed: true } : {}),
    ...(checkFailed && latest?.error ? { checkError: latest.error } : {}),
    ...(latest && (checking || checkFailed) ? { checkTaskId: latest.id } : {}),
  };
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

/**
 * 「校验完成情况」要复核的那些：**待检查 + 仍未修复**。
 *
 * 为什么不是"只复核待检查"：复核的时机就是**修完之后**——你按工单修了 7 条"仍未修复"，再点校验，
 * 想知道的正是"这几条现在还在不在"。只认待检查的话，修完那一刻按钮反而变成灰的
 * （真反馈："为什么我点不了校验完成情况的按钮了"）。
 * 已修复 / 场景已变的不在这里：它们已经是结论（场景已变是"原判据不存在"，不是"还要修"），
 * 除非显式指名（`tester_dispatch({checks:[…]})` 仍可按 id 点单条）。
 */
export function verifyTargets(run: Run): CheckItem[] {
  return checklistOf(run).filter((item) => item.status === 'open' || item.status === 'unfixed');
}

/** 还没复核的条目（「校验完成情况」默认复核这些）。 */
export function openChecks(run: Run): CheckItem[] {
  return checklistOf(run).filter((item) => item.status === 'open');
}

/**
 * 已经复核成「已修复」的条目——面板上的「移除已修复」拿它当目标。
 *
 * 与 `dismissed` 是两回事：已移除的本来就不在清单里（`checklistOf` 已经滤掉），这里返回的是
 * "还在清单上、且已经验过不在了"的那些——一键清理的就是它们。判据只此一份，面板不自己筛。
 */
export function fixedChecks(run: Run): CheckItem[] {
  return checklistOf(run).filter((item) => item.status === 'fixed');
}

export interface ChecklistStats {
  total: number;
  dismissed: number;
  open: number;
  fixed: number;
  unfixed: number;
  unclear: number;
  /** 复核为"场景已变"的条数（原判据已不存在；不是新问题，也不进"要动手"的集合）。 */
  obsolete: number;
  /** 正在核验的条数（复核任务在跑）：进度条之外的"逐条在跑"，面板用它在每张卡上显示 loading。 */
  checking: number;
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
    obsolete: 0,
    checking: 0,
    ...(run.checklist?.checkedAt ? { checkedAt: run.checklist.checkedAt } : {}),
  };
  for (const item of items) {
    if (item.status === 'open') stats.open += 1;
    else if (item.status === 'fixed') stats.fixed += 1;
    else if (item.status === 'unfixed') stats.unfixed += 1;
    else if (item.status === 'obsolete') stats.obsolete += 1;
    else stats.unclear += 1;
    // 正在跑的与"已经有结论"是两件事：重跑一条已修复的，状态仍显示旧结论 + 核验中。
    if (item.checking) stats.checking += 1;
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
    `【测试专家】「${run.title}」有 ${items.length} 条待检查项（按主次排序${items.length > limit ? `，这里列出前 ${limit} 条` : ''}）：`,
    '',
    ...lines,
    '',
    // 这条消息是**给模型干活的工单**：只留"干什么、别自吹"。复核怎么走是用户自己在面板上的操作，
    // 不该塞进模型的任务里（真反馈：后半句多余）。也不用 markdown（这条消息以纯文本呈现）。
    // 还有一条真反馈：多条问题常常共享同一个改动点（同一处判据 / 同一张表 / 同一段编排），
    // 逐条打补丁的结果往往是同一规则又写一份——所以先归组、共享点只改一次，并说清覆盖了哪几条。
    '请逐条修复。',
    '动手前先归组：多条问题可能共享同一个改动点（同一处判据 / 同一张表 / 同一段编排）。先按根因归类，把共享点改一次，别逐条打补丁——逐条补出来的，往往就是同一规则的第二份实现。',
    '改完对照每条的来源与复现，说清这次改动覆盖（或牵连）了哪几条，没动的单独列出来；被牵连到的条目要回去确认没有回退。',
    '修完不要自己宣布通过。',
  ].join('\n');
}
