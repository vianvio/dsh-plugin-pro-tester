/**
 * 治理的三条达标判词（场景全覆盖 / 端到端 ≥70% / 总覆盖率 ≥85%）。
 *
 * 单独成文件是为了让 `domain/governance.ts` 留在文件预算内；判据本身只有这一份——
 * 面板的四个数字、工具回执、注入主对话的任务书读的都是它。
 */
import { COVERAGE_TARGETS, normalizeMeasurement, percent, scenarioStats, type GovernanceState } from './governance.js';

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
export function governanceVerdicts(
  state: GovernanceState,
  diskCases?: readonly { scenarioId?: string; path?: string; command?: string }[],
): { scenario: TargetVerdict; e2e: TargetVerdict; total: TargetVerdict } {
  const stats = scenarioStats(state, diskCases);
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
