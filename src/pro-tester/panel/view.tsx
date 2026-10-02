/**
 * 面板主体：**只读的观察面 + 三个动作**（新建 / 清空 / 刷新）。
 *
 * 它不推导任何东西——阶段、任务状态、发现、证据都直接来自 run（`describeScope`、`scorecard`、
 * `compareFindings` 都是 domain 的纯函数）。这样面板与工具、报告看到的永远是同一份事实。
 *
 * 五块按排查时的阅读顺序排：
 * 概览（现在什么状态）→ 阶段（走到哪了）→ 探针（并行跑的那些）→ 发现（含证据等级）→ 报告。
 */
import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { scorecard, severityLabel } from '../domain/finding.js';
import { checklistStats } from '../domain/checklist.js';
import { describeScope } from '../domain/run.js';
import { PHASES } from '../method/skill.js';
import { STRATEGY_TEXT_LIST } from '../method/strategies.js';
import { DirectionPicker } from './direction-picker.js';
import { useReport, useRepos, useRunState } from './hooks.js';
import { PHASE_ORDER } from './labels.js';
import { chip } from './parts.js';
import { NewRunForm } from './new-run-form.js';
import { FindingsTab } from './tabs/findings.js';
import { ChecksTab } from './tabs/checks.js';
import { PlanTab } from './tabs/plan.js';
import { ProcessTab } from './tabs/process.js';
import { ReportTab } from './tabs/report.js';
import { COLORS } from './theme.js';
import { selectionKey, type PanelProps, type Selection } from './types.js';

type Tab = 'process' | 'findings' | 'checks' | 'plan' | 'report';

/** 全部方向（新建时默认全选；run 视图里用来算"未跑"）。 */
const ALL_DIRECTIONS = STRATEGY_TEXT_LIST.map((strategy) => strategy.id);

export function ProTesterPanel(props: PanelProps) {
  const { call } = props;
  // 当前会话：**活读取**（面板开着时切会话也跟着切）；静态的 `cwd`/`sessionId` 是回退
  // （测试与截图直接喂值）。两者都没有时，仓库列表由宿主按 app 的 cwd 兜底。
  const liveSession = props.session?.() ?? {};
  const cwd = props.cwd ?? liveSession.cwd;
  const sessionId = props.sessionId ?? liveSession.id;
  const { state, error, busy, refresh, act, setError } = useRunState(call, props.state ?? null);
  const [tab, setTab] = useState<Tab>(props.initialTab ?? 'process');
  /** 两种入口：按提交记录（默认）/ 按描述。 */
  const [newMode, setNewMode] = useState<'git' | 'describe'>('git');
  const [newTitle, setNewTitle] = useState('');
  const [selections, setSelections] = useState<Selection[]>([]);
  /** 这次要跑哪些分析方向：默认全选（收窄是显式动作）。 */
  const [newDirections, setNewDirections] = useState<string[]>(ALL_DIRECTIONS);
  /** run 视图里的补派选择：`null` = 跟随默认（只勾没跑过的方向）。用户手动改过就记下来。 */
  const [dispatchChoice, setDispatchChoice] = useState<string[] | null>(null);
  const [openFinding, setOpenFinding] = useState('');
  const { report, reload: loadReport } = useReport(call, tab === 'report', state?.run?.updatedAt, setError, props.initialReport ?? '');
  const { repos, error: reposError, loading: loadingRepos, load: loadRepos } = useRepos(call, cwd, newMode === 'git', props.repos ?? null, setError);

  const toggleSelection = useCallback((selection: Selection) => {
    setSelections((current) => (current.some((item) => selectionKey(item) === selectionKey(selection)) ? current.filter((item) => selectionKey(item) !== selectionKey(selection)) : [...current, selection]));
  }, []);
  const toggleIn = (setter: Dispatch<SetStateAction<string[]>>) => (id: string) =>
    setter((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  /** 两种入口共用一个"新建"：选了东西走提交记录，否则走描述（描述为空 = 模型自行判断）。 */
  const createRun = useCallback(async () => {
    const strategies = newDirections.length === ALL_DIRECTIONS.length ? {} : { strategies: newDirections };
    const payload = newMode === 'git' ? { mode: 'git', targets: selections, cwd, ...strategies } : { mode: 'describe', description: newTitle.trim(), cwd, ...strategies };
    await act('pro-tester/new', payload);
    setSelections([]);
  }, [newMode, selections, newTitle, newDirections, cwd, act]);

  const run = state?.run ?? null;
  const cards = useMemo(() => {
    const base = run ? scorecard(run) : { total: 0, verified: 0, static: 0, blockers: 0, verifiedShare: 1, byKind: {}, bySeverity: {} };
    return { ...base, commands: (run?.tasks ?? []).reduce((sum, task) => sum + task.commandsRun, 0) };
  }, [run]);
  const phaseIndex = run ? Math.max(0, PHASE_ORDER.indexOf(run.phase)) : 0;
  const checkStats = run ? checklistStats(run) : { total: 0, dismissed: 0, open: 0, fixed: 0, unfixed: 0, unclear: 0 };

  /** 方向覆盖：哪个方向已经有探针（含失败/在跑的——"覆盖"指派过，不是"成功"）。 */
  const coveredMap = useMemo(() => {
    const covered = new Map<string, boolean>();
    for (const task of run?.tasks ?? []) if (task.strategy) covered.set(task.strategy, true);
    return Object.fromEntries(ALL_DIRECTIONS.map((id) => [id, covered.get(id) === true]));
  }, [run]);
  // 覆盖情况一变（新建/补派/清空），补派选择回到默认；手动改过的选择在覆盖不变时保留。
  const coverageKey = (run?.tasks ?? []).map((task) => task.strategy ?? '').join(',');
  useEffect(() => {
    setDispatchChoice(null);
  }, [run?.id, coverageKey]);
  const defaultDispatch = ALL_DIRECTIONS.filter((id) => !coveredMap[id]);
  const dispatchDirs = dispatchChoice ?? defaultDispatch;
  const toggleDispatch = (id: string) =>
    setDispatchChoice((current) => {
      const base = current ?? defaultDispatch;
      return base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
    });

  const tabButton = (id: Tab, label: string, badge?: number) => (
    <button
      key={id}
      type="button"
      onClick={() => setTab(id)}
      style={{
        background: tab === id ? '#ffffff14' : 'transparent',
        border: `1px solid ${tab === id ? COLORS.accent + '88' : 'transparent'}`,
        color: tab === id ? COLORS.color : COLORS.muted,
        borderRadius: 6,
        padding: '3px 8px',
        fontSize: 12,
        cursor: 'pointer',
      }}
    >
      {label}
      {badge !== undefined && badge > 0 ? ` ${badge}` : ''}
    </button>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, padding: 12, fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>测试专家</strong>
        <span style={{ color: COLORS.muted, fontSize: 11 }}>
          {state ? (state.parallelism.available ? `并行可用（${state.parallelism.providers.join('/') || '—'}）` : `不可并行：${state.parallelism.reason ?? ''}`) : '读取中…'}
        </span>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={() => void refresh()} style={{ background: 'transparent', border: `1px solid #ffffff33`, color: COLORS.muted, borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}>
          刷新
        </button>
        {run && (
          <button type="button" disabled={busy} onClick={() => void act('pro-tester/clear')} style={{ background: 'transparent', border: `1px solid #ffffff33`, color: COLORS.muted, borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}>
            清空
          </button>
        )}
      </div>

      {error && <div style={{ marginTop: 8, padding: 8, border: `1px solid ${COLORS.bad}66`, borderRadius: 6, color: COLORS.bad, fontSize: 12 }}>{error}</div>}

      {!run ? (
        <NewRunForm
          mode={newMode}
          onMode={setNewMode}
          description={newTitle}
          onDescription={setNewTitle}
          directions={newDirections}
          onToggleDirection={toggleIn(setNewDirections)}
          repos={repos}
          reposError={reposError}
          loadingRepos={loadingRepos}
          onLoadRepos={() => void loadRepos()}
          selections={selections}
          onToggle={toggleSelection}
          onSelectNone={() => setSelections([])}
          busy={busy}
          onCreate={createRun}
        />
      ) : (
        <>
          <div style={{ marginTop: 10 }}>
            <div style={{ fontWeight: 600 }}>{run.title}</div>
            {/* 范围走 describeScope：提交记录那条路（targets）也说得出来，否则会显示"范围未指定"。 */}
            <div style={{ color: COLORS.muted, fontSize: 11, marginTop: 2 }}>
              {describeScope(run.scope)}
              {run.scope.claim ? ` · 要验：${run.scope.claim}` : ''}
            </div>
            <div style={{ marginTop: 6 }}>
              {chip(`发现 ${cards.total}`, COLORS.accent)}
              {chip(`已验证 ${cards.verified}`, COLORS.ok)}
              {chip(`仅静态 ${cards.static}`, COLORS.warn)}
              {cards.blockers > 0 && chip(`${severityLabel('blocker')} ${cards.blockers}`, COLORS.bad)}
              {chip(`命令 ${cards.commands}`, COLORS.muted)}
              {chip(`探针 ${run.tasks.length}`, COLORS.muted)}
            </div>
          </div>

          {/* 阶段条：走完了哪几步一眼可见 */}
          <div style={{ display: 'flex', gap: 4, marginTop: 10 }}>
            {PHASES.map((phase, index) => (
              <div key={phase.id} style={{ flex: 1, textAlign: 'center' }} title={phase.hint}>
                <div style={{ height: 4, borderRadius: 2, background: index <= phaseIndex ? COLORS.accent : '#ffffff1f' }} />
                <div style={{ fontSize: 10, marginTop: 4, color: index <= phaseIndex ? COLORS.color : COLORS.muted }}>{phase.label}</div>
              </div>
            ))}
          </div>

          {/* 方向覆盖 + 补派：默认勾"没跑过的方向"，一键补上；也可以手动改选后重跑。 */}
          <div style={{ border: `1px solid #ffffff1a`, borderRadius: 8, padding: 8, marginTop: 8, background: '#ffffff08' }}>
            <DirectionPicker selected={dispatchDirs} onToggle={toggleDispatch} covered={coveredMap} disabled={busy} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
              <button
                type="button"
                disabled={busy || dispatchDirs.length === 0}
                onClick={() => void act('pro-tester/dispatch', { strategies: dispatchDirs })}
                style={{ background: COLORS.accent, border: 0, color: '#0b1220', borderRadius: 6, padding: '4px 10px', fontSize: 11, fontWeight: 600, cursor: dispatchDirs.length ? 'pointer' : 'default', opacity: busy || dispatchDirs.length === 0 ? 0.5 : 1 }}
              >
                派探针
              </button>
              <span style={{ fontSize: 11, color: COLORS.muted }}>
                {dispatchDirs.length ? `将派 ${dispatchDirs.length} 个方向（已跑的方向也可以重跑）` : '没有选方向'}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 4, marginTop: 10, flexWrap: 'wrap' }}>
            {tabButton('process', '过程')}
            {tabButton('findings', '发现', cards.total)}
            {tabButton('checks', '待检查', checkStats.open)}
            {tabButton('plan', '方案', run.plan.unit.length + run.plan.e2e.length)}
            {tabButton('report', '报告')}
          </div>

          <div style={{ flex: 1, minHeight: 0, overflow: 'auto', marginTop: 8, paddingRight: 2 }}>
            {tab === 'process' && <ProcessTab run={run} />}
            {tab === 'findings' && <FindingsTab run={run} openFinding={openFinding} onToggle={(id) => setOpenFinding((current) => (current === id ? '' : id))} />}
            {tab === 'checks' && <ChecksTab run={run} sessionId={sessionId} busy={busy} act={act} />}
            {tab === 'plan' && <PlanTab run={run} />}
            {tab === 'report' && <ReportTab report={report} onReload={() => void loadReport()} />}
          </div>
        </>
      )}
    </div>
  );
}
