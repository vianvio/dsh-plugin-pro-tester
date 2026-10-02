/**
 * 测试工程的数据模型与**证据纪律**。
 *
 * 这个文件里只有纯函数：面板要展示什么、报告怎么写、以及最要紧的那一条——
 * **一条发现算不算"已验证"**。它不读文件、不起子代理、不认识 cordis，所以能被单测直接钉住。
 *
 * ## 为什么"证据等级"是这个插件的心脏
 *
 * 模型很擅长写出一段听起来像 bug 的话。它读了一个函数、觉得边界没处理，于是写"这里有越界风险"——
 * 这是**猜想**，不是发现。它和一条真 bug 的区别只有一个：**有没有真的跑过一次并留下输出**。
 *
 * 所以这里不采信模型自报的"我验证过了"，而是从**证据本身**推：有执行过的命令、有退出码、
 * 有观察到的输出，才叫 `verified`；只读了代码就是 `static`。报告里两者**分区展示**，
 * 混在一起就等于把猜想当成结论发给别人。
 */

/** 一条发现的类别。前四个是"系统问题"，后两个是"测试缺口"。 */
export const FINDING_KINDS = ['bug', 'architecture', 'implementation', 'duplication', 'test-gap', 'risk'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

/** 严重度。`blocker` 只给"这条路径根本不工作"或"会丢数据/越权"这类。 */
export const SEVERITIES = ['blocker', 'major', 'minor', 'nit'] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * 证据等级。**不是模型填的**，是 `evidenceLevelOf()` 从证据推出来的。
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
  /** 子代理自报的结论摘要（一行）。 */
  summary?: string;
  findingIds: string[];
  evidenceIds: string[];
  /** 子代理自己跑过的命令条数——用于面板上"它到底动不动手"。 */
  commandsRun: number;
  /** 失败原因（子代理挂掉/超时/返回不合规）。 */
  error?: string;
}

export type Phase = 'scout' | 'dispatch' | 'verify' | 'report' | 'done';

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

export interface Run {
  id: string;
  /** 一句话说清"测什么、验什么声称"。 */
  title: string;
  /** 范围：仓库根、模块、入口。 */
  scope: {
    repo?: string;
    paths: string[];
    claim?: string;
    /** 这次测试是怎么起头的。 */
    mode?: RunMode;
    /** 从提交记录里选的那些目标（展开后）。 */
    targets?: ScopeTarget[];
  };
  phase: Phase;
  createdAt: number;
  updatedAt: number;
  tasks: Task[];
  findings: Finding[];
  evidence: Evidence[];
  plan: RunPlan;
  events: RunEvent[];
}

/** 范围的一行摘要——面板、状态、报告三处共用，免得各写一遍。 */
export function describeScope(scope: Run['scope']): string {
  if (scope.targets?.length) {
    const parts = scope.targets.map((target) => target.label || (target.error ? `（展开失败：${target.error}）` : `仓库 ${target.name}`));
    return `${parts.join('；')}${scope.paths.length ? ` · 另看 ${scope.paths.join('、')}` : ''}`;
  }
  if (scope.paths.length) return scope.paths.join(' · ');
  if (scope.repo) return `仓库 ${scope.repo}`;
  return scope.mode === 'describe' ? '模型自行判断' : '未指定';
}

export const EMPTY_RUN = (id: string, title: string, scope: Run['scope']): Run => ({
  id,
  title,
  scope,
  phase: 'scout',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  tasks: [],
  findings: [],
  evidence: [],
  plan: { unit: [], e2e: [] },
  events: [],
});

/** 事件与证据都做上限：面板要的是"过程"，不是把内存吃干。 */
export const MAX_EVENTS = 300;
export const MAX_EVIDENCE = 200;
/** 单条输出的留存上限（字符）：够看清失败原因，又不至于把 run 文件撑爆。 */
export const MAX_OUTPUT_CHARS = 8000;

export function clipOutput(text: string, limit = MAX_OUTPUT_CHARS): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  // 头尾都留：失败的现场常常在最后几行（栈、退出原因），而"跑了什么"在前面。
  const head = Math.ceil(limit * 0.6);
  const tail = limit - head;
  return { text: `${text.slice(0, head)}\n…（中间省略 ${text.length - limit} 字符）…\n${text.slice(-tail)}`, truncated: true };
}

export interface EvidenceInput {
  command?: string;
  cwd?: string;
  exitCode?: number;
  output?: string;
  /** 模型自报"跑过了"。**只用来拒，不用来采信**：它为真但缺命令/输出时仍然只是 static。 */
  executed?: boolean;
}

/**
 * 一条发现算不算已验证。
 *
 * 判据是证据本身，不是主张：**有命令、有非空输出**才算跑过。模型说"我验证过了"不足采信——
 * `executed` 只在这条判据的**否定方向**上有效（显式说没跑过 → 一定是 static）。
 */
export function evidenceLevelOf(input: EvidenceInput): EvidenceLevel {
  if (input.executed === false) return 'static';
  const command = (input.command ?? '').trim();
  const output = (input.output ?? '').trim();
  return command.length > 0 && output.length > 0 ? 'verified' : 'static';
}

/** 一条发现有资格进"可复现 bug 列表"吗。 */
export function isReproducible(finding: Finding): boolean {
  return finding.evidenceLevel === 'verified' && finding.repro.length > 0 && finding.evidenceIds.length > 0;
}

export interface Scorecard {
  total: number;
  verified: number;
  static: number;
  blockers: number;
  /** 已验证占比，0–1（没有发现时是 1——空 run 不该被算成低分）。 */
  verifiedShare: number;
  byKind: Record<FindingKind, number>;
  bySeverity: Record<Severity, number>;
}

export function scorecard(run: Pick<Run, 'findings'>): Scorecard {
  const byKind = Object.fromEntries(FINDING_KINDS.map((kind) => [kind, 0])) as Record<FindingKind, number>;
  const bySeverity = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0])) as Record<Severity, number>;
  let verified = 0;
  for (const finding of run.findings) {
    byKind[finding.kind] += 1;
    bySeverity[finding.severity] += 1;
    if (finding.evidenceLevel === 'verified') verified += 1;
  }
  const total = run.findings.length;
  return {
    total,
    verified,
    static: total - verified,
    blockers: bySeverity.blocker,
    verifiedShare: total === 0 ? 1 : verified / total,
    byKind,
    bySeverity,
  };
}

const KIND_LABEL: Record<FindingKind, string> = {
  bug: '实现错误',
  architecture: '架构：抽象分层',
  implementation: '实现缺陷',
  duplication: '重复代码',
  'test-gap': '测试缺口',
  risk: '风险',
};

export function kindLabel(kind: FindingKind): string {
  return KIND_LABEL[kind] ?? kind;
}

const SEVERITY_LABEL: Record<Severity, string> = { blocker: '阻塞', major: '重要', minor: '次要', nit: '细节' };

export function severityLabel(severity: Severity): string {
  return SEVERITY_LABEL[severity] ?? severity;
}

/** 面板与报告共用的排序：阻塞在前，然后已验证在前——**能复现的先说**。 */
export function compareFindings(left: Finding, right: Finding): number {
  const severity = SEVERITIES.indexOf(left.severity) - SEVERITIES.indexOf(right.severity);
  if (severity !== 0) return severity;
  const level = (left.evidenceLevel === 'verified' ? 0 : 1) - (right.evidenceLevel === 'verified' ? 0 : 1);
  if (level !== 0) return level;
  return left.at - right.at;
}

export function formatMs(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}
