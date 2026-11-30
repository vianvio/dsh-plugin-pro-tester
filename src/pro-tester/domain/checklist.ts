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
import type { CheckStatus, Finding, Run, Task } from './types.js';

/** 一次复核的结果。 */
export interface CheckResult {
  status: CheckStatus;
  at: number;
  /** 复核者的一句话说明（可选）。 */
  note?: string;
  /** 支撑这次结论的证据（复核命令与输出）。 */
  evidenceIds?: string[];
  /** 哪条复核任务做的。 */
  taskId?: string;
}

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

/**
 * 状态名：**穷举 switch，没有 `?? status` 兜底**。
 *
 * 从前它是一张 `Record` 再 `?? status`——那张表把"加了一个状态但忘了写名字"这件事吞掉了：
 * 面板上会出现一个英文 id（或者干脆什么都没写），而没有任何测试会红。穷举 switch 让
 * 新增状态时**编译期就报错**（`CheckStatus` 与 `CHECK_STATUSES` 在 `domain/types.ts`）。
 */
export interface Checklist {
  /** 用户手动删除、不再跟踪的发现 id。删除只影响清单，不删发现。 */
  dismissed?: string[];
  /** 发现 id → 复核结果。 */
  results?: Record<string, CheckResult>;
  /** 最近一次「校验完成情况」的时间。 */
  checkedAt?: number;
}

export type ChecklistEntryStatus = CheckStatus | 'open';

export interface CheckStatusMeta {
  label: string;
  /** Markdown 清单勾选框：`[x]` 已解决、`[-]` 有明确归宿/无需继续跟、`[ ]` 仍待处理。 */
  markdownBox: '[x]' | '[-]' | '[ ]';
  inFixQueue: boolean;
  inVerifyQueue: boolean;
  tone: 'muted' | 'ok' | 'bad' | 'warn' | 'accent';
  hint: string;
}

/**
 * 复核/归宿状态的**唯一穷举元信息表**：新增状态时编译期全量报错，消除分散条件分支。
 */
export const CHECK_STATUS_META: Record<ChecklistEntryStatus, CheckStatusMeta> = {
  open: {
    label: '待检查',
    markdownBox: '[ ]',
    inFixQueue: true,
    inVerifyQueue: true,
    tone: 'muted',
    hint: '复核状态：点上面的「校验完成情况」会按当时的证据重跑一遍',
  },
  fixed: {
    label: '已修复',
    markdownBox: '[x]',
    inFixQueue: false,
    inVerifyQueue: false,
    tone: 'ok',
    hint: '已验证修复或写回已修结论',
  },
  unfixed: {
    label: '仍未修复',
    markdownBox: '[ ]',
    inFixQueue: true,
    inVerifyQueue: true,
    tone: 'bad',
    hint: '复核结论：原问题仍存在，需要继续修复后再校验',
  },
  unclear: {
    label: '说不清',
    markdownBox: '[ ]',
    inFixQueue: false,
    inVerifyQueue: false,
    tone: 'warn',
    hint: '复核结论：无法确定是否已修，请展开查看复核说明',
  },
  obsolete: {
    label: '场景已变',
    markdownBox: '[-]',
    inFixQueue: true,
    inVerifyQueue: false,
    tone: 'accent',
    hint: '复核结论：原场景已变——修复/重构之后原来的判据或位置已经不存在，按原样复核已无从谈起（展开看复核说明里的命令与原因）',
  },
  wontfix: {
    label: '不修（已写理由）',
    markdownBox: '[-]',
    inFixQueue: false,
    inVerifyQueue: false,
    tone: 'muted',
    hint: '修复阶段结论：决定不修并已写明理由（展开看说明）',
  },
  manual: {
    label: '需人工确认',
    markdownBox: '[-]',
    inFixQueue: false,
    inVerifyQueue: false,
    tone: 'warn',
    hint: '修复阶段结论：需要人工拍板决定后再推进（可直接在卡片上选「确认要修 / 已解决 / 不修」）',
  },
};

export function checkStatusLabel(status: ChecklistEntryStatus): string {
  return CHECK_STATUS_META[status].label;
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
 * 已修复 / 场景已变的不在这里：它们已经是结论（场景已变是"原判据不存在"，不是"还要复核"），
 * 除非显式指名（`tester_dispatch({checks:[…]})` 仍可按 id 点单条）。
 */
export function verifyTargets(run: Run): CheckItem[] {
  return checklistOf(run).filter((item) => CHECK_STATUS_META[item.status].inVerifyQueue);
}

/**
 * 「开始修复」要投出去的条目：**待检查 + 仍未修复 + 场景已变**（由 `CHECK_STATUS_META.inFixQueue` 唯一定义）。
 */
export function fixTargets(run: Run): CheckItem[] {
  return checklistOf(run).filter((item) => CHECK_STATUS_META[item.status].inFixQueue);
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
  /** 修复阶段写回「不修」的条数（有理由；不进工单）。 */
  wontfix: number;
  /** 修复阶段写回「需人工确认」的条数（要人拍板；不进工单）。 */
  manual: number;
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
    wontfix: 0,
    manual: 0,
    checking: 0,
    ...(run.checklist?.checkedAt ? { checkedAt: run.checklist.checkedAt } : {}),
  };
  for (const item of items) {
    const status: ChecklistEntryStatus = item.status;
    switch (status) {
      case 'open': stats.open += 1; break;
      case 'fixed': stats.fixed += 1; break;
      case 'unfixed': stats.unfixed += 1; break;
      case 'unclear': stats.unclear += 1; break;
      case 'obsolete': stats.obsolete += 1; break;
      case 'wontfix': stats.wontfix += 1; break;
      case 'manual': stats.manual += 1; break;
      default: {
        const exhaustive: never = status;
        void exhaustive;
        stats.unclear += 1;
      }
    }
    if (item.checking) stats.checking += 1;
  }
  return stats;
}
