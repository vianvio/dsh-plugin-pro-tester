/**
 * **测试方案治理**：当前仓库的端到端场景覆盖度 + 代码覆盖率目标（领域规则）。
 *
 * 为什么要有这一层（用户拍的需求，起因是真实痛点）：反复探测会让**用例越来越多**——每次 run 都按
 * "这条发现要有个能跑的用例"生产几条，跑完留在仓库里；老用例的兼容性（还能不能跑）与可用性
 * （断言的是不是正确行为）没人管。要治的是**覆盖度**，而覆盖度的单位是**场景（业务链路）**：
 *
 * 1. **先设计场景，再与用户确认**——模型提的只是候选（`proposed`），人确认过的（`confirmed`）
 *    才算数；确认要做的必须**全覆盖**，这是唯一的硬指标；
 * 2. **代码覆盖率两个下限**：端到端场景全跑过之后 **≥70%**，加上单测 **≥85%**
 *    （`COVERAGE_TARGETS`；数字必须来自真跑过的命令）。
 *
 * **作用域是仓库，不是某一次 run**（用户拍的："他是针对当前仓库的检测"）：场景与覆盖率是这份仓库的
 * 测试资产，跨 run 累积——所以它有自己的入口（对话区里与「测试专家」并列的视图）与自己的一份存储
 * （`persistence/governance-store.ts`），不挂在 run 上。
 *
 * 判据都在这里（覆盖率怎么算、缺口是哪些、达标没有、治理正文怎么写），面板、工具、报告读同一份——
 * 两处各算一次必然分叉（"面板说还差 2 个场景、工具说齐了"）。
 */
import { isRunnable } from './case.js';
import type { PlanItem } from './types.js';

/** 覆盖率下限（用户拍的）：端到端场景验证后 70%，加上单测 85%。 */
export const COVERAGE_TARGETS = { e2e: 0.7, total: 0.85 } as const;

export type ScenarioStatus = 'proposed' | 'confirmed' | 'rejected';

/** 端到端场景（业务链路）：**覆盖度的单位**。 */
export interface Scenario {
  id: string;
  name: string;
  /** 这条链路的步骤（按顺序），面板画成流程。 */
  steps: string[];
  /** 这个场景成立时应该看到什么（验收点）。 */
  expected?: string;
  status: ScenarioStatus;
  /** 覆盖它的端到端用例（命令 / 用例 id / 发现 id）。空 = 缺口。 */
  coveredBy?: string[];
  note?: string;
  at: number;
}

/** 一次覆盖率测量：**必须带跑过的命令与输出**（没有命令的覆盖率不是证据）。 */
export interface CoverageMeasurement {
  e2e: number;
  total: number;
  command: string;
  output: string;
  at: number;
}

/** 这份仓库的治理状态（一份文件一份，见 `persistence/governance-store.ts`）。 */
export interface GovernanceState {
  /** 这份治理属于哪个仓库（范围根）。 */
  repo: string;
  scenarios: Scenario[];
  coverage?: CoverageMeasurement;
  /** 这份仓库现在有多少条用例（单测 + 端到端）——反复探测的"用例堆"有多大，先看得见。 */
  cases?: PlanItem[];
  updatedAt: number;
}

export const EMPTY_GOVERNANCE = (repo: string): GovernanceState => ({ repo, scenarios: [], updatedAt: 0 });

/** 场景的状态名（面板与报告共用一份，别处不许再写一份中文）。 */
export const SCENARIO_STATUS_LABEL: Record<ScenarioStatus, string> = {
  proposed: '待确认',
  confirmed: '已确认',
  rejected: '不需要',
};

export const SCENARIO_STATUSES: readonly ScenarioStatus[] = ['proposed', 'confirmed', 'rejected'];

/** 覆盖率数字说成人话（0.72 → 72%；没测过 → 未测）。 */
export function percent(value: number | undefined | null): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '未测';
  return `${Math.round(value * 100)}%`;
}

/** 场景覆盖率的说法：**没开始谈覆盖时说"未开始"**（说 100% 会被读成"已经达标"）。 */
export function scenarioRateLabel(stats: { rate?: number }): string {
  return stats.rate === undefined ? '未开始' : percent(stats.rate);
}

/**
 * 覆盖率的写法归一：0.72 与 72 都见过（模型两种都写过）——**超过 1 就当百分数**（除以 100）。
 *
 * 不归一就会出现"覆盖率 7200%"这种报告；也不报错——那会让一次已经跑完的覆盖率测量白丢。
 */
export function normalizeRate(raw: unknown): number | undefined {
  const value = typeof raw === 'string' ? Number(raw.replace(/%$/, '')) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  const rate = value > 1 ? value / 100 : value;
  return rate > 1 ? 1 : rate;
}

/** 老数据 / 半截对象 → 结构化场景（形状自己保证，别指望调用方先规整过）。 */
export function normalizeScenario(raw: unknown, fallbackId: string): Scenario | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Partial<Scenario>;
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name) return undefined;
  const steps = Array.isArray(item.steps) ? item.steps.filter((step): step is string => typeof step === 'string' && step.trim() !== '') : [];
  const status = SCENARIO_STATUSES.includes(item.status as ScenarioStatus) ? (item.status as ScenarioStatus) : 'proposed';
  const coveredBy = Array.isArray(item.coveredBy) ? item.coveredBy.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '') : [];
  return {
    id: typeof item.id === 'string' && item.id ? item.id : fallbackId,
    name,
    steps,
    status,
    at: typeof item.at === 'number' ? item.at : 0,
    ...(typeof item.expected === 'string' && item.expected ? { expected: item.expected } : {}),
    ...(coveredBy.length ? { coveredBy } : {}),
    ...(typeof item.note === 'string' && item.note ? { note: item.note } : {}),
  };
}

/** 一份治理状态规整过（读盘与工具两边共用；形状不对的丢掉而不是让面板崩）。 */
export function normalizeGovernance(raw: unknown, repo: string): GovernanceState {
  const item = (raw ?? {}) as Partial<GovernanceState>;
  const scenarios = (Array.isArray(item.scenarios) ? item.scenarios : [])
    .map((entry, index) => normalizeScenario(entry, `sc_${index}`))
    .filter((entry): entry is Scenario => Boolean(entry));
  const coverage = normalizeMeasurement(item.coverage);
  return {
    repo,
    scenarios,
    ...(coverage ? { coverage } : {}),
    ...(Array.isArray(item.cases) ? { cases: item.cases as PlanItem[] } : {}),
    updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
  };
}

/** 覆盖率测量：形状不对（缺数字或没有命令）就当作"没测过"——**没有命令的覆盖率不是证据**。 */
export function normalizeMeasurement(raw: unknown): CoverageMeasurement | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Partial<CoverageMeasurement>;
  const e2e = normalizeRate(item.e2e);
  const total = normalizeRate(item.total);
  if (e2e === undefined || total === undefined) return undefined;
  return {
    e2e,
    total,
    command: typeof item.command === 'string' ? item.command : '',
    output: typeof item.output === 'string' ? item.output : '',
    at: typeof item.at === 'number' ? item.at : 0,
  };
}

export interface ScenarioStats {
  total: number;
  proposed: number;
  confirmed: number;
  rejected: number;
  /** 已确认且**有用例覆盖**的场景数。 */
  covered: number;
  /**
   * 场景覆盖率 = covered / confirmed。
   *
   * **还没有已确认场景时是 `undefined`（未开始），不是 1**：显示成 100% 会让人以为"已经达标了"
   * （真事故：治理刚打开时四个数里躺着"场景覆盖率 100%"，而场景 0 个）。
   */
  rate?: number;
  /** **缺口**：已确认但没有覆盖的场景（治理要补的就是这些）。 */
  gaps: Scenario[];
  /** 候选：还没与用户确认的（治理第一步是把它们问清楚）。 */
  pending: Scenario[];
}

/** 场景覆盖的现状（面板的数字行、工具的回执、治理正文读的都是它）。 */
export function scenarioStats(state: GovernanceState): ScenarioStats {
  const scenarios = state.scenarios;
  const confirmed = scenarios.filter((item) => item.status === 'confirmed');
  const covered = confirmed.filter((item) => (item.coveredBy?.length ?? 0) > 0);
  return {
    total: scenarios.length,
    proposed: scenarios.filter((item) => item.status === 'proposed').length,
    confirmed: confirmed.length,
    rejected: scenarios.filter((item) => item.status === 'rejected').length,
    covered: covered.length,
    ...(confirmed.length ? { rate: covered.length / confirmed.length } : {}),
    gaps: confirmed.filter((item) => !(item.coveredBy?.length ?? 0)),
    pending: scenarios.filter((item) => item.status === 'proposed'),
  };
}

/** 一条目标的达标判词（面板上的 chip 与工具回执共用）。 */
export interface TargetVerdict {
  label: string;
  target?: number;
  actual?: number;
  ok: boolean;
  text: string;
}

/**
 * 治理的三条判词：场景全覆盖 / e2e 覆盖率 ≥70% / 总覆盖率 ≥85%。
 *
 * "没测"与"没达标"必须分开说：没测是**还没做**（该去跑），没达标是**做完了不够**（该去补）。
 */
export function governanceVerdicts(state: GovernanceState): { scenario: TargetVerdict; e2e: TargetVerdict; total: TargetVerdict } {
  const stats = scenarioStats(state);
  const measured = normalizeMeasurement(state.coverage);
  // 达标 = **至少有一个已确认的场景**、没有缺口、没有待确认。
  // "一个场景都没有"不算达标（与"场景覆盖率 100%"是同一类错：空集合不能说已经做到了）。
  const scenarioOk = stats.confirmed > 0 && stats.gaps.length === 0 && stats.pending.length === 0;
  const scenarioText = stats.total === 0
    ? '还没有场景：先设计业务链路，再与用户确认'
    : scenarioOk
      ? `已确认 ${stats.confirmed} 个场景全部有覆盖`
      : [stats.gaps.length ? `还有 ${stats.gaps.length} 个已确认场景没有覆盖` : '', stats.pending.length ? `${stats.pending.length} 个候选还没与用户确认` : '']
          .filter(Boolean)
          .join('；') || '还没有确认要做的场景（候选都没定，或者都被标成"不需要"）';
  const rate = (target: number, actual: number | undefined, what: string): TargetVerdict => {
    if (actual === undefined) return { label: what, target, ok: false, text: `还没测：跑一次覆盖率，把命令与输出一起交回来（目标 ${percent(target)}）` };
    const ok = actual >= target;
    return { label: what, target, actual, ok, text: ok ? `${percent(actual)} ≥ ${percent(target)}` : `${percent(actual)} < ${percent(target)}（还差 ${percent(target - actual)}）` };
  };
  return {
    scenario: { label: '场景全覆盖', ok: scenarioOk, text: scenarioText },
    e2e: rate(COVERAGE_TARGETS.e2e, measured?.e2e, '端到端覆盖率'),
    total: rate(COVERAGE_TARGETS.total, measured?.total, '总覆盖率'),
  };
}

/** 治理这一页抬头要看的几个数（面板一屏能看完）。 */
export interface GovernanceSummary {
  scenarioCount: number;
  confirmed: number;
  scenarioRate?: number;
  e2e?: number;
  total?: number;
  cases: number;
  runnableCases: number;
}

export function governanceSummary(state: GovernanceState): GovernanceSummary {
  const stats = scenarioStats(state);
  const measured = normalizeMeasurement(state.coverage);
  const cases = state.cases ?? [];
  return {
    scenarioCount: stats.total,
    confirmed: stats.confirmed,
    ...(stats.rate === undefined ? {} : { scenarioRate: stats.rate }),
    cases: cases.length,
    runnableCases: cases.filter(isRunnable).length,
    ...(measured ? { e2e: measured.e2e, total: measured.total } : {}),
  };
}
