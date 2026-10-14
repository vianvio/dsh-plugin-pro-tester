/**
 * 「一次并行分派里的一个子任务」的形状：**探针任务的类型只有这一份**。
 *
 * 为什么单独成文件：`domain/types.ts` 是整棵数据模型（run / 发现 / 证据 / 清单 / 事件），而任务这一块
 * 自己有两条容易写错的判据——状态的唯一来源、以及"哪些字段要跟着每次 `mutate` 落盘"。分出来之后
 * 它也能被 `dispatch/`、面板与报告各处引用，而不必顺着整份 types 读一遍。
 *
 * 这一层只有类型与常量（与 `domain/` 的其余部分同一条规矩）：不读文件、不认识框架。
 */

/**
 * 任务的五种状态。**这一份是唯一来源**：读盘时的守卫（`persistence/normalize.ts`）从前自己
 * 又抄了一遍这个数组——加一个状态时改一处漏一处，漏的那处会把新状态静默改成 `failed`。
 */
export const TASK_STATES = ['queued', 'running', 'ok', 'failed', 'aborted'] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** 一次并行分派里的一个子任务（一个子代理）。 */
export interface Task {
  id: string;
  label: string;
  /** 交给它的范围：模块/文件/接口。 */
  area: string;
  prompt: string;
  state: TaskState;
  provider: string;
  startedAt: number;
  endedAt?: number;
  /** 这个探针用的分析策略（`tester_dispatch` 按策略分派时填，见 `domain/strategy.ts`）。 */
  strategy?: string;
  /** 策略的显示名：面板/报告直接显示，不必再查表。 */
  strategyLabel?: string;
  /** 子代理自报的结论摘要（一行）。 */
  summary?: string;
  findingIds: string[];
  evidenceIds: string[];
  /** 子代理自己跑过的命令条数——用于面板上"它到底动不动手"。 */
  commandsRun: number;
  /** 失败原因（子代理挂掉/超时/返回不合规）。 */
  error?: string;
  /**
   * 子代理的会话 id。
   *
   * 留下来只为了一件事：**探针挂了的时候，"去看它自己的日志"要指得出来**。模型或桥接拒绝、
   * 额度不足、被取消这类原因不会出现在我们的返回里（驱动只给一个 `stopReason`），只在子会话里。
   */
  childId?: string;
  /**
   * 这是一条**复核任务**：它要回答的是"这条发现还在不在"，不是找新问题。
   * 结构化回传也走另一套契约（见 `dispatch/check.ts`），回收时写进 `run.checklist`，不产生新发现。
   */
  checkOf?: string;
  /**
   * 这次结果的**交付路径**（`.pro-tester/results/<run>/probe-N.json`）。
   *
   * 为什么留在任务上：回收时要知道**去哪个文件读结果**（`dispatch/delivery.ts`），而这条路径正是当初
   * 写进提示词里的那一条——重算一次就等于"再猜一遍它当时被要求写哪"。探针与宿主在同一个进程里，
   * 同一份判据（`dispatch/self-check.ts` 的 `deliverPathFor`）同时喂给提示词与回收两处，才不会漂。
   *
   * 只存**路径**，不存整段契约正文：任务条目会随每次 `mutate` 落进增量日志，正文那几百字属于提示词
   * （`prompt-file.ts` 的旁路），不属于状态。
   */
  resultFilePath?: string;
}
