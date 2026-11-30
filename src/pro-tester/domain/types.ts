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

/**
 * 任务（`Task` / `TaskState`）的形状住在 `domain/task.ts`——它有自己的两条判据（状态的唯一来源、
 * 哪些字段落盘），而这里只做转载：**形状的定义只有一份**（那边）。
 */
export { TASK_STATES, type Task, type TaskState } from './task.js';
import type { Task } from './task.js';

/**
 * 范围（`RunScope` / `ScopeTarget` / `TargetSelection`）的形状住在 `domain/scope.ts`——
 * 它们的量级撑满了一整个模块，而这里只做转载：**形状的定义只有一份**（那边）。
 */
import type { RunScope } from './scope.js';

export type { RunMode, RunScope, ScopeTarget, TargetKind, TargetSelection } from './scope.js';

/** 一条发现的类别。前四个是"系统问题"，后两个是"测试缺口"。 */
export const FINDING_KINDS = ['bug', 'architecture', 'implementation', 'duplication', 'test-gap', 'risk', 'dead-code'] as const;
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

/**
 * 证据硬度细分（与 `EvidenceLevel` 正交，不破坏原有二值契约）：
 *
 * * `reproduced` —— 动态执行/复现（跑测试、脚本、接口等非只读命令，或用例跑出 `caught`）；
 * * `observed` —— 静态只读核查（`grep` / `rg` / `sed -n` / `cat` / `git log` 等只读命令输出）；
 * * `static` —— 纯读代码推断（未执行命令）。
 */
export type EvidenceStrength = 'reproduced' | 'observed' | 'static';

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

import type { TestCase } from './case.js';

/**
 * 用例相关的形状（`TestCase` / `CaseRun` / `CaseOutcome`）住在 `domain/case.ts`——
 * 它们与"怎么归一化、怎么判结局、统计多少条跑过"是同一件事，而这里只做转载：
 * **形状的定义只有一份**（那边）。`Finding.case` 用的就是那一个 `TestCase`。
 */
export type { CaseOutcome, CaseRun, TestCase } from './case.js';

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
  /** 证据硬度细分：`reproduced`（动态复现）/ `observed`（静态核查）/ `static`（仅静态）。 */
  evidenceStrength?: EvidenceStrength;
  /** 宿主确定性闸门的核验备注（如文件不存在、行号越界、不在范围、锚在忽略路径；fail-open 不删发现）。 */
  gateNotes?: string[];
  /** 同文件相近行号的关联发现 id（跨探针同根因聚合用）。 */
  relatedFindingIds?: string[];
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
  /** 什么样的测试能抓住它（一句话）。**能写成可执行用例的，用例优先**：见 `case`。 */
  test?: string;
  /**
   * 这条发现的**可执行用例**：跑它就能把现象再看见一次（`dispatch/run-case.ts` 落盘真跑，
   * 输出归档成证据）。给不出用例的发现照样收，但面板/报告会把它标成「无用例」——
   * 让"只是一句话"这件事看得见，而不是当成等价结论。
   */
  case?: TestCase;
  evidenceIds: string[];
  /** `host` 或子代理任务 id。 */
  source: string;
  at: number;
}

export type Phase = 'scout' | 'dispatch' | 'verify' | 'report' | 'done';

/**
 * 复核一条待检查项的结论：`fixed` / `unfixed` / `unclear` / `obsolete`（原场景已变：原判据/位置已不存在，
 * 要有命令证明）。四种都只回答这一条，**不产生新问题**——修复/重构后原场景变了，结论也该跟着演化。
 *
 * `CHECK_STATUSES` 与类型同为**唯一来源**（面板的标签表、复核契约、读盘守卫都读它）。
 */
export const CHECK_STATUSES = ['fixed', 'unfixed', 'unclear', 'obsolete', 'wontfix', 'manual'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

/**
 * **复核（校验）**允许的结论：只有这四个。
 *
 * 复核回答的是"这条还在不在"，它**不决定"修不修"**——`wontfix` / `manual` 是修复阶段由模型
 * 回写出来的（`tester_resolve`）。分开写是为了不出现"复核者替人拍板决定不修"这种事。
 */
export const CHECK_VERDICTS = ['fixed', 'unfixed', 'unclear', 'obsolete'] as const;

/** **修复阶段**回写允许的结论：修掉 / 不修（带理由）/ 需人工确认（带要人做什么）。 */
export const FIX_OUTCOMES = ['fixed', 'wontfix', 'manual'] as const;


/** 待检查清单的状态（面板按钮维护，见 `domain/checklist.ts`）。 */


/** 面板上那条时间线，也是"过程"的留痕。 */
export interface RunEvent {
  at: number;
  phase: Phase | 'note';
  message: string;
  data?: Record<string, unknown>;
}

/**
 * 方案里的一条：**具体到能落盘、能跑的测试用例代码**，不是一句描述。
 *
 * 真反馈：「端到端测试方案应该是具体的测试用例代码，并且可交互执行的，而不是现在这样只是文字描述」。
 * 形状与「发现的用例」是同一份（`TestCase`）：能一键运行，跑出来的输出按证据归档
 * （`run.evidence`），结论不再是「我觉得应该这么测」。
 */
export interface PlanItem extends Omit<TestCase, 'run'> {
  id: string;
  /** 一句话：这条测哪条真实路径（面板与报告的行标题）。 */
  title: string;
}

export interface RunPlan {
  /** 单测方案。 */
  unit: PlanItem[];
  /** 端到端方案。 */
  e2e: PlanItem[];
}

import type { Checklist } from './checklist.js';
import type { FixLoopState } from './fix-loop.js';

// 两个"状态"类型的家已搬到各自的逻辑模块（`types.ts` 只留骨架）；这里转出，读 run 的地方不用多记路径。
export type { CheckResult, Checklist } from './checklist.js';
export type { FixLoopState } from './fix-loop.js';

export interface Run {
  id: string;
  /** 开始诊断时固定的主会话；子代理、复核与后续消息均归属它。旧记录可能没有。 */
  sessionId?: string;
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
   * **修复监督**的状态（只有点了「开始修复」的那个会话/那份 run 才有它）。
   *
   * 它记录"这次修复的拦截开着没有、拦了几次、为什么关的"（见 `domain/fix-loop.ts`）。
   * 判据挂在 run 上而不是进程里：run 本来就按会话分文件，所以**别的会话碰不到这份状态**——
   * 用户的要求是"只针对触发开始修复的那个会话"。
   */
  fixLoop?: FixLoopState;
  /**
   * 报告生成过的时刻。
   *
   * 阶段（`run.phase`）由 `domain/run.ts` 从状态推：有探针在跑 = dispatch，都回收了 = verify，
   * 出过报告 = done。没有这个字段就推不出 done。
   */
  reportAt?: number;
  /**
   * 报告**落在哪个文件**（绝对路径；规则见 `domain/report-file.ts`）。没出过报告就没有它。
   *
   * 进对话的是这个路径，不是整份报告（一份 run 的报告三万多 token，一次就能把上下文吃干）。
   * 记下来而不是每次现算：范围根是会被换掉的（重开一次测试、换个仓库），而"上次那份报告在哪"是个
   * 事实——回执、`tester_status` 与「开始修复」的工单都读它，谁也不许再拼一次路径。
   */
  reportPath?: string;
  /**
   * 报告正文是哪一刻写出来的（报告抬头「生成时间」的**唯一来源**）。
   *
   * 为什么要单独一个字段、而不是渲染时现取 `Date.now()`：面板的「复制报告」会反复点，而**同一份 run
   * 每次渲染都盖一个新时间戳，报告就永远"变了"**——于是每点一次都重写一遍文件、往时间线里再记一笔
   * "生成了报告"，"报告真的更新了"这件事就淹没在噪声里。有了它，内容没变时两次渲染逐字节相同，
   * `host/report-io.ts` 那句"内容一样就不写"才真的生效。
   */
  reportWrittenAt?: number;
}

/** 宿主半的构建与加载状态（跨端 RPC 类型，供 host / panel-rpc / panel 共用，禁止 panel-rpc 反向依赖 panel/）。 */
export interface HostBuildInfo {
  marker: string;
  loadedAt: number;
  bundlePath: string;
  loadedMtime: number | null;
  diskMtime: number | null;
  /** 磁盘上的产物比宿主加载时更新：宿主的改动要**重启 DSH** 才生效。 */
  stale: boolean;
}

/** 事件与证据都做上限：面板要的是"过程"，不是把内存吃干。 */
export const MAX_EVENTS = 300;export const MAX_EVIDENCE = 200;
/** 单条输出的留存上限（字符）：够看清失败原因，又不至于把 run 文件撑爆。 */
export const MAX_OUTPUT_CHARS = 8000;
