/**
 * 方向条：**每个方向现在什么状态**，外加"把没跑成的补上"。
 *
 * ## 重新设计过（真反馈："这部分交互应该过时了"）
 *
 * 从前这条用的是新建表单那套**多选 + 一个「重跑」按钮**：先勾，再点。它过时在两点——
 *
 * 1. **一个控件两套语义**：复选框在新建时是"这次跑哪几个"（决策），在 run 视图里变成"重跑哪几个"
 *    （操作），连标题都还是创建期的"默认全选；不收窄就是全跑"，挂在已经开跑的 run 上很怪；
 * 2. **多一步没有信息量的操作**：要补的就是"没跑成的那些"，默认值永远对——让人先勾一遍再点，
 *    只是在走流程。新建早就自动开跑了，这条不该再长得像启动开关。
 *
 * 现在是**状态 + 动作**：每个方向一行（状态词、最新一次的命令数与发现数、单方向动作），
 * 顶部一行汇总 + 一个「补跑没跑成的（N）」（只在真有没跑成的时候出现）。
 * 想只补某一个，就点那一行的「补跑」——单选在**动作**上，不再用复选框表达。
 *
 * 状态读的还是 `latestAttempts` + 任务状态（与报告里的方向覆盖、面板其它地方同一份判据）。
 */
import { taskColor } from './labels.js';
import { latestAttempts, taskOutcome, type LatestAttempt } from '../domain/run.js';
import {
  GOVERNANCE_STRATEGIES,
  PROBE_STRATEGIES,
  STRATEGY_GROUPS,
  STRATEGY_GROUP_META,
  STRATEGY_META_LIST,
  intendedStrategiesOf,
  strategyIdOf,
} from '../domain/strategy.js';
import { chip } from './parts.js';
import { COLORS, tint } from './theme.js';
import type { PanelEndpoint } from '../domain/panel-endpoints.js';
import type { Run } from './types.js';

/** 日常代码探测默认方向（11 项，不含套件治理组）。 */
export const DEFAULT_PROBE_DIRECTIONS: string[] = [...PROBE_STRATEGIES];
/** 测试套件治理默认方向（3 项）。 */
export const GOVERNANCE_DIRECTIONS: string[] = [...GOVERNANCE_STRATEGIES];
/** 全部已登记方向（代码探测 + 测试套件治理）。 */
export const ALL_DIRECTIONS: string[] = STRATEGY_META_LIST.map((strategy) => strategy.id);

/** 一个方向的现状：把任务结局搬过来，每个 TaskState 都有归宿（aborted 不再被伪装成 failed）。 */
type DirectionState = 'ok' | 'running' | 'failed' | 'aborted' | 'none';

const STATE_TEXT: Record<DirectionState, { label: string; color: string }> = {
  ok: { label: '已完成', color: taskColor('ok', COLORS) },
  running: { label: '执行中', color: taskColor('running', COLORS) },
  // 失败用 taskColor（= COLORS.bad）：同一个「失败」在方向条与过程页必须是同一种红（真发现 #14）。
  failed: { label: '失败', color: taskColor('failed', COLORS) },
  aborted: { label: '已中止', color: taskColor('aborted', COLORS) },
  none: { label: '未执行', color: COLORS.muted },
};

/** 任务结局 → 方向条状态：映射只有这一处，判据仍在 `taskOutcome`。 */
const DISPLAY_STATE: Record<'ok' | 'failed' | 'aborted' | 'active', DirectionState> = {
  ok: 'ok',
  failed: 'failed',
  aborted: 'aborted',
  active: 'running',
};

export function DirectionBar({
  run,
  busy,
  sessionId,
  act,
}: {
  run: Run;
  busy: boolean;
  sessionId?: string;
  act: (endpoint: PanelEndpoint, payload?: unknown) => Promise<any>;
}) {
  /** 每个方向**最新一次**的尝试（含更早派过几次）。重跑过的方向有多条任务，但"现在什么状态"只有一个答案。 */
  const latest = new Map<string, LatestAttempt>();
  for (const attempt of latestAttempts({ tasks: run.tasks })) {
    // 归一化：历史 run 里的旧 id 读成今天的 id（与报告里 `groupCoverage` 同一条判据）。
    const resolved = strategyIdOf(attempt.task.strategy);
    if (resolved) latest.set(resolved, attempt);
  }
  const stateOf = (id: string): DirectionState => {
    const task = latest.get(id)?.task;
    if (!task) return 'none';
    // 结局判据只有 domain 的 `taskOutcome` 一处：aborted 有它自己的状态，不再被折进 failed。
    return DISPLAY_STATE[taskOutcome(task)];
  };

  // 方向条与报告 `strategySummary` / `groupCoverage` 读同一份目标集合（`intendedStrategiesOf`）：
  // 治理 run 只盯治理组，代码探测 run 只盯代码探测四组，显式全选则展示全部五组。
  const activeIds = intendedStrategiesOf(run);
  const activeSet = new Set<string>(activeIds);
  const states = activeIds.map((id) => ({ id, state: stateOf(id) }));
  const tally = states.reduce<Record<DirectionState, number>>((counts, entry) => ({ ...counts, [entry.state]: counts[entry.state] + 1 }), { ok: 0, running: 0, failed: 0, aborted: 0, none: 0 });
  const groups = STRATEGY_GROUPS.map((group) => {
    const ids = STRATEGY_META_LIST.filter((strategy) => strategy.group === group && activeSet.has(strategy.id)).map((strategy) => strategy.id);
    const done = ids.filter((id) => stateOf(id) === 'ok' || stateOf(id) === DISPLAY_STATE.active).length;
    return { group, ids, done, empty: done === 0 };
  }).filter((entry) => entry.ids.length > 0);
  /** 尚未完成的（未执行 + 失败 + 已中止）：一键补跑的就是这一批。 */
  const unfinished = states.filter((entry) => entry.state === 'failed' || entry.state === 'aborted' || entry.state === 'none').map((entry) => entry.id);
  const narrowed = (run.scope.strategies ?? []).filter((id) => ALL_DIRECTIONS.includes(id));

  const dispatch = (strategies: string[]) => void act('pro-tester/dispatch', { strategies, sessionId });
  const action = (label: string, strategies: string[], disabled: boolean) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => dispatch(strategies)}
      style={{
        background: 'transparent',
        border: `1px solid ${tint(COLORS.accent, 40)}`,
        color: COLORS.accent,
        borderRadius: 6,
        padding: '2px 8px',
        fontSize: 11,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </button>
  );

  return (
    <section className="pt-coverage" aria-label="分析方向覆盖">
      <div className="pt-coverage-header"><h2>方向执行情况 <span>{tally.ok} / {activeIds.length} 完成</span></h2>{unfinished.length > 0 && action(`补跑未完成的（${unfinished.length}）`, unfinished, busy)}</div>
      <div className="pt-coverage-summary">
        <div>方向：已完成 {tally.ok} · 失败 {tally.failed}{tally.aborted ? ` · 已中止 ${tally.aborted}` : ''} · 执行中 {tally.running} · 未执行 {tally.none}</div>
        {narrowed.length > 0 && narrowed.length < activeIds.length && <div>本次收窄 {narrowed.length}/{activeIds.length}</div>}
        <div style={{ margin: '4px 0 0', fontSize: 10 }} title="覆盖面的单位是组：整组没人看，比单个方向没跑更该处理">按组：{groups.map((entry) => `${STRATEGY_GROUP_META[entry.group].label} ${entry.done}/${entry.ids.length}${entry.empty ? '（这一类没人看）' : ''}`).join(' · ')}</div>
      </div>
      <div className="pt-coverage-grid">
        {groups.map((entry) => (
          <section key={entry.group} className="pt-coverage-group-box">
            <h3 className="pt-coverage-group">{STRATEGY_GROUP_META[entry.group].label}</h3>
            {STRATEGY_META_LIST.filter((strategy) => strategy.group === entry.group && activeSet.has(strategy.id)).map((strategy) => {
              const state = stateOf(strategy.id);
              const attempt = latest.get(strategy.id);
              const running = state === DISPLAY_STATE.active;
              return (
                <div key={strategy.id} className="pt-direction-row">
                  <div className="pt-direction-row-head"><span title={strategy.whenToUse}>{strategy.label}</span>{chip(STATE_TEXT[state].label, STATE_TEXT[state].color)}</div>
                  <div className="pt-direction-row-foot">
                    <span>{attempt ? `${attempt.task.commandsRun} 条命令 · ${attempt.task.findingIds.length} 条发现${attempt.attempts > 1 ? ` · 已执行 ${attempt.attempts} 次` : ''}` : '尚未开始'}</span>
                    {running ? <span style={{ color: COLORS.accent }}>执行中…</span> : action(state === 'ok' ? '重新执行' : '补跑', [strategy.id], busy)}
                  </div>
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </section>
  );
}
