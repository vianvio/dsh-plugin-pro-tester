/**
 * **测试方案治理**：当前仓库的场景覆盖度 + 代码覆盖率目标（领域规则；用例清单在 `governance-cases.ts`）。
 *
 * 两条硬指标（用户拍的）：**确认过的场景必须全覆盖**；**代码覆盖率端到端 ≥70%、加单测 ≥85%**。
 * 作用域是**仓库**（"针对当前仓库的检测"）：跨 run 累积，落在项目目录里（`persistence/governance-store.ts`）。
 * 判据只有这一份——面板、工具、注入主对话的任务书读的都是它。
 */
import { isRunnable } from './case.js';
import {
  GOVERNANCE_DIR,
  caseTargetOf,
  isManagedCaseTarget,
  managedCases,
  normalizeCaseItem,
  type CaseItem,
  type SuiteScan,
} from './governance-cases.js';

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

/**
 * **一条被治理的用例**（端到端或单测）。
 *
 * 关键口径（用户拍的）：**探测与治理用的是同一批用例**——探测负责"用"和"新增"，治理负责
 * 整合、去重、按维护性评估、必要时淘汰。所以清单是**一份**：`governance.json` 里记着谁在清单里，
 * 治理目录下只留清单里的用例文件（不在清单里的一律清掉，见 `host/governance-cases.ts`）。
 *
 * `status` 是它现在的位置：
 * * `new` —— 探测刚新增、还没被治理过（**允许存在，但不能一直没人管**）；
 * * `kept` —— 治理评估后保留（有明确目的、不重复、能跑）；
 * * `dropped` —— 治理判定淘汰（重复 / 失效 / 维护性差）——文件会被删掉，清单里只留一条墓碑记录。
 */
export interface GovernanceState {
  /** 这份治理属于哪个仓库（范围根）。 */
  repo: string;
  /** **只留要做的场景**：候选在确认前存在，被标"不需要"的直接删掉（用户拍的：没必要记录）。 */
  scenarios: Scenario[];
  /** 用例清单（探测新增 + 治理整合后的结果；见 `CaseItem`）。 */
  cases: CaseItem[];
  coverage?: CoverageMeasurement;
  updatedAt: number;
}

/** 治理目录（在**项目目录**里，可入库、可 review）：场景与用例代码的规范落点。 */
export const EMPTY_GOVERNANCE = (repo: string): GovernanceState => ({ repo, scenarios: [], cases: [], updatedAt: 0 });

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
  const cases = (Array.isArray(item.cases) ? item.cases : [])
    .map((entry, index) => normalizeCaseItem(entry, `case_${index}`))
    .filter((entry): entry is CaseItem => Boolean(entry));
  return {
    repo,
    scenarios,
    cases,
    ...(coverage ? { coverage } : {}),
    updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
  };
}

/** 覆盖率测量：形状不对（缺数字或没有命令）就当作"没测过"——**没有命令的覆盖率不是证据**。 */
export function normalizeMeasurement(raw: unknown): CoverageMeasurement | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Partial<CoverageMeasurement>;
  const e2e = normalizeRate(item.e2e);
  const total = normalizeRate(item.total);
  const command = typeof item.command === 'string' ? item.command.trim() : '';
  if (e2e === undefined || total === undefined || !command) return undefined;
  return {
    e2e,
    total,
    command,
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

/** 面板/接口拿到的实时治理快照：持久化基线（场景 + 覆盖率）+ 实时磁盘盘点（`.pro-tester/cases/`）。 */
export interface GovernanceSnapshot extends GovernanceState {
  suite?: SuiteScan;
  cwdSource?: string;
  note?: string;
}

/**
 * 某条场景被哪些正式用例覆盖（单一真相：同时供 `scenarioStats`、工具回执与面板卡片消费）。
 *
 * 优先认 `.pro-tester/cases/` 磁盘扫描出的 `@scenario` 绑定，兼容 `GovernanceState.cases` 与旧 `coveredBy`。
 */
export function scenarioCoverRefs(
  scenario: Scenario,
  cases: readonly { scenarioId?: string; status?: string; target?: string; path?: string; command?: string }[],
): string[] {
  const refs = new Set<string>();
  for (const item of cases) {
    if (item.status === 'dropped') continue;
    if (item.scenarioId === scenario.id) {
      const ref = item.path ?? item.target ?? item.command;
      if (ref) refs.add(ref);
    }
  }
  for (const legacy of scenario.coveredBy ?? []) {
    if (legacy.trim()) refs.add(legacy.trim());
  }
  return [...refs];
}

/** 某条场景有没有被覆盖（单一判据：彻底消除"顶部显示 100%、卡片标缺口"的分叉）。 */
export function isScenarioCovered(
  scenario: Scenario,
  cases: readonly { scenarioId?: string; status?: string; target?: string; path?: string; command?: string }[],
): boolean {
  return scenarioCoverRefs(scenario, cases).length > 0;
}

/**
 * 计算场景覆盖判据的有效用例池（单一真相）：
 * 一旦传入了 `.pro-tester/cases/` 的实时磁盘盘点 `diskCases`，所有落点位于 `.pro-tester/` 内的
 * 历史 `state.cases` 记录都让位于磁盘真相，只保留仓库既有 `test/` 等外部登记项，彻底消除"删盘后仍报 100% 达标"。
 */
export function effectiveCoverPool(
  state: GovernanceState,
  diskCases?: readonly { scenarioId?: string; path?: string; command?: string }[],
): readonly { scenarioId?: string; status?: string; target?: string; path?: string; command?: string }[] {
  if (!diskCases) return managedCases(state);
  const external = managedCases(state).filter((item) => {
    const target = (item.target ?? caseTargetOf(item)).replace(/^\.\//, '');
    return !isManagedCaseTarget(target) && !target.startsWith(`${GOVERNANCE_DIR}/`);
  });
  return [...diskCases, ...external];
}

/** 场景覆盖的现状（面板的数字行、工具的回执、探针事实读的都是它）。 */
export function scenarioStats(
  state: GovernanceState,
  diskCases?: readonly { scenarioId?: string; path?: string; command?: string }[],
): ScenarioStats {
  const scenarios = state.scenarios;
  const confirmed = scenarios.filter((item) => item.status === 'confirmed');
  const pool = effectiveCoverPool(state, diskCases);
  const covered = confirmed.filter((item) => isScenarioCovered(item, pool));
  return {
    total: scenarios.length,
    proposed: scenarios.filter((item) => item.status === 'proposed').length,
    confirmed: confirmed.length,
    rejected: scenarios.filter((item) => item.status === 'rejected').length,
    covered: covered.length,
    ...(confirmed.length ? { rate: covered.length / confirmed.length } : {}),
    gaps: confirmed.filter((item) => !isScenarioCovered(item, pool)),
    pending: scenarios.filter((item) => item.status === 'proposed'),
  };
}

export interface GovernanceSummary {
  scenarioCount: number;
  confirmed: number;
  scenarioRate?: number;
  e2e?: number;
  total?: number;
  cases: number;
  runnableCases: number;
}

export function governanceSummary(
  state: GovernanceState,
  diskCases?: readonly { scenarioId?: string; path?: string; command?: string }[],
): GovernanceSummary {
  const stats = scenarioStats(state, diskCases);
  const measured = normalizeMeasurement(state.coverage);
  if (diskCases) {
    return {
      scenarioCount: stats.total,
      confirmed: stats.confirmed,
      ...(stats.rate === undefined ? {} : { scenarioRate: stats.rate }),
      cases: diskCases.length,
      runnableCases: diskCases.length,
      ...(measured ? { e2e: measured.e2e, total: measured.total } : {}),
    };
  }
  const cases = managedCases(state);
  // "能跑"看的是**落点与跑法**：既有测试文件（只登记、无内联代码）照样能跑，不能只数带代码的那些。
  return {
    scenarioCount: stats.total,
    confirmed: stats.confirmed,
    ...(stats.rate === undefined ? {} : { scenarioRate: stats.rate }),
    cases: cases.length,
    runnableCases: cases.filter((item) => (item.target ?? item.code ?? '').trim().length > 0 && (isRunnable(item) || Boolean(item.target))).length,
    ...(measured ? { e2e: measured.e2e, total: measured.total } : {}),
  };
}
