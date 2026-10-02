/**
 * 领域类型：这个插件里"一次测试"长什么样。
 *
 * 这一层**只有类型与常量**：不读文件、不起子代理、不认识 cordis，也不认识 React。
 * 面板（浏览器）、工具（宿主）、报告三处读的是同一份定义——一条发现的形状只有一种写法。
 *
 * 数据模型是一棵三层小树，围绕"每条发现都要能回溯"长出来：
 *
 * ```
 * Run ─┬─ scope.targets   这次测的是哪些提交/哪些文件（提交记录那条路的凭据）
 *      ├─ tasks[]         每个子代理探针：状态、耗时、跑了几条命令、产出几条发现
 *      ├─ findings[]      发现：等级由证据推，指向 evidenceIds
 *      └─ evidence[]      原始证据：命令 + 退出码 + 输出（截断但标注）+ 来源
 * ```
 */

/** 一条发现的类别。前四个是"系统问题"，后两个是"测试缺口"。 */
export const FINDING_KINDS = ['bug', 'architecture', 'implementation', 'duplication', 'test-gap', 'risk'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

/** 严重度。`blocker` 只给"这条路径根本不工作"或"会丢数据/越权"这类。 */
export const SEVERITIES = ['blocker', 'major', 'minor', 'nit'] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * 证据等级。**不是模型填的**，是 `domain/evidence.ts` 的 `evidenceLevelOf()` 从证据推出来的。
 *
 * * `verified` —— 有执行过的命令、有观察到的输出（能照着复现，能照着排查）；
 * * `static` —— 只读了代码（是**怀疑**，报告里单独一区，标题就叫"未验证的怀疑"）。
 */
export type EvidenceLevel = 'verified' | 'static';

/** 一条原始证据：跑过的命令与它真实吐出来的东西。 */
export interface Evidence {
  id: string;
  /** 真实执行过的命令行（不含"我打算跑"）。 */
  command: string;
  /** 从哪个目录跑的——复现的一半信息在这里。 */
  cwd?: string;
  /** 退出码。没跑到退出（超时/被杀）时省略。 */
  exitCode?: number;
  /** 观察到的输出（截断后）。**这是"客观数据"那一条**。 */
  output: string;
  /** 输出是被截断的（面板与报告都要说明，避免让人以为这就是全部）。 */
  truncated?: boolean;
  at: number;
  /** 谁产出的：宿主 `host`，或某个子代理任务 `task:<id>`。 */
  source: string;
}

export interface Finding {
  id: string;
  title: string;
  kind: FindingKind;
  severity: Severity;
  /** 系统里的哪一块（模块/文件/链路名）。 */
  area: string;
  /** 代码位置，`path:line`。 */
  where?: string;
  evidenceLevel: EvidenceLevel;
  /** 复现步骤或命令。`verified` 时至少一条。 */
  repro: string[];
  /** 期望发生什么。 */
  expected?: string;
  /** 实际观察到什么（与某条 evidence 对应）。 */
  observed?: string;
  /** 根因：具体到 file:line 与那句判断，不接受"可能是……"。 */
  cause: string;
  /** 改法。 */
  fix?: string;
  /** 什么样的测试能抓住它。 */
  test?: string;
  evidenceIds: string[];
  /** `host` 或子代理任务 id。 */
  source: string;
  at: number;
}

export type TaskState = 'queued' | 'running' | 'ok' | 'failed' | 'aborted';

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
   * 这是一条**复核任务**：它要回答的是"这条发现还在不在"，不是找新问题。
   * 结构化回传也走另一套契约（见 `dispatch/check.ts`），回收时写进 `run.checklist`，不产生新发现。
   */
  checkOf?: string;
}

export type Phase = 'scout' | 'dispatch' | 'verify' | 'report' | 'done';

/** 复核一条待检查项的结论。只允许这三种——复核不产生新问题。 */
export type CheckStatus = 'fixed' | 'unfixed' | 'unclear';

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

/** 待检查清单的状态（面板按钮维护，见 `domain/checklist.ts`）。 */
export interface Checklist {
  /** 用户手动删除、不再跟踪的发现 id。删除只影响清单，不删发现。 */
  dismissed?: string[];
  /** 发现 id → 复核结果。 */
  results?: Record<string, CheckResult>;
  /** 最近一次「校验完成情况」的时间。 */
  checkedAt?: number;
}

/** 面板上那条时间线，也是"过程"的留痕。 */
export interface RunEvent {
  at: number;
  phase: Phase | 'note';
  message: string;
  data?: Record<string, unknown>;
}

export interface RunPlan {
  /** 单测方案：一条一条，能照着写。 */
  unit: string[];
  /** 端到端方案。 */
  e2e: string[];
}

/**
 * 这次测的是什么。两种来源，**必须是其中一种**：
 *
 * * `git` —— 用户（或模型）从提交记录里点出来的：未提交改动 / 某次提交 / 某条分支；
 * * `describe` —— 一句话描述；描述为空就是"模型自行判断"（这时运行记录里要如实说）。
 */
export type RunMode = 'git' | 'describe';

export type TargetKind = 'uncommitted' | 'commit' | 'branch';

/** 面板/工具里一个被勾选的目标（还没展开）。 */
export interface TargetSelection {
  repo: string;
  kind: TargetKind;
  /** 提交 sha 或分支名；`uncommitted` 不用。 */
  ref?: string;
}

/** 展开后的范围：具体到哪些提交、哪些文件。探针按这个跑，不按"随便看看这个目录"。 */
export interface ScopeTarget {
  repo: string;
  name: string;
  kind: TargetKind;
  ref?: string;
  /** 一行说明（面板与报告都用它）。 */
  label: string;
  commits: { sha: string; subject: string }[];
  files: string[];
  /** 分支目标才有：相对哪条基线。 */
  base?: string;
  /** 展开失败时写这里。**失败要如实说**，不能假装范围很明确。 */
  error?: string;
}

/** 这次测试的范围。两种入口写出来的形状只有一种。 */
export interface RunScope {
  repo?: string;
  paths: string[];
  claim?: string;
  /** 这次测试是怎么起头的。 */
  mode?: RunMode;
  /** 从提交记录里选的那些目标（展开后）。 */
  targets?: ScopeTarget[];
  /**
   * 这次要跑哪些分析方向（面板多选或工具传入的意图）。**缺省 = 全部方向**——
   * 收窄必须是显式动作，而且报告会把没跑的方向标出来。
   */
  strategies?: string[];
}

export interface Run {
  id: string;
  /** 一句话说清"测什么、验什么声称"。 */
  title: string;
  scope: RunScope;
  phase: Phase;
  createdAt: number;
  updatedAt: number;
  tasks: Task[];
  findings: Finding[];
  evidence: Evidence[];
  plan: RunPlan;
  events: RunEvent[];
  /** 待检查清单的状态：用户删掉了哪些、复核结论是什么（见 `domain/checklist.ts`）。 */
  checklist?: Checklist;
  /**
   * 报告生成过的时刻。
   *
   * 阶段（`run.phase`）由 `domain/run.ts` 从状态推：有探针在跑 = dispatch，都回收了 = verify，
   * 出过报告 = done。没有这个字段就推不出 done。
   */
  reportAt?: number;
}

/** 事件与证据都做上限：面板要的是"过程"，不是把内存吃干。 */
export const MAX_EVENTS = 300;export const MAX_EVIDENCE = 200;
/** 单条输出的留存上限（字符）：够看清失败原因，又不至于把 run 文件撑爆。 */
export const MAX_OUTPUT_CHARS = 8000;
