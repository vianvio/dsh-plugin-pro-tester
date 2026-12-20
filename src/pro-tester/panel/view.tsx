/**
 * Testing workspace (Scheme B — 彻底单入口):
 * 取消顶栏分裂的「探测 / 测试方案治理」双能力切换；
 * 新建测试统一承接「按提交记录 / 按描述 / 治理测试套件」全链路，顶栏仅保留轻量「场景与基线」抽屉入口，
 * 无论在新建态还是 run 进行态都能随时查看/拍板核心场景与 `.pro-tester/cases/` 基线。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { evidenceLevelLabel } from '../domain/evidence.js';
import { scorecard, severityLabel } from '../domain/finding.js';
import { checklistStats } from '../domain/checklist.js';
import { agentWorking, hasActiveTasks, latestAttempts, PHASES } from '../domain/run.js';
import { describeScope } from '../domain/scope.js';
import { DEFAULT_PROBE_DIRECTIONS, DirectionBar, GOVERNANCE_DIRECTIONS } from './direction-bar.js';
import { useGovernance, useRepos, useRunState } from './hooks.js';
import { isReportCopyWarning, reportCopyLabel, type ReportCopyReply } from './report-copy.js';
import { PHASE_ORDER } from './labels.js';
import { PANEL_KEYFRAMES, chip } from './parts.js';
import { Icon } from './icons.js';
import { WORKSPACE_STYLE } from './workspace-style.js';
import { NewRunForm } from './new-run-form.js';
import { FindingsTab } from './tabs/findings.js';
import { GovernancePanel } from './governance.js';
import { ProcessTab } from './tabs/process.js';
import { COLORS } from './theme.js';
import { selectionKey, type NewRunMode, type PanelProps, type PanelTab, type Selection } from './types.js';

type Tab = PanelTab;
const RUN_TABS: readonly Tab[] = ['directions', 'findings', 'process'];

export function ProTesterPanel(props: PanelProps) {
  const { call } = props;
  const mainRef = useRef<HTMLElement>(null);
  const ownerSession = props.session?.() ?? {};
  // 只有显式选择的目录可覆盖实时工作区。绑定层另传原会话快照。
  const cwd = props.cwd;
  const sessionId = props.sessionId ?? ownerSession.id;
  const { state, error, busy, act, setError } = useRunState(call, sessionId, props.state ?? null);
  const baseline = useGovernance(call, cwd, sessionId);
  const [tab, setTab] = useState<Tab>(props.initialTab ?? 'directions');
  /** 顶栏轻抽屉：随时展开/收起当前仓库的场景与 `.pro-tester/cases/` 基线，不打断当前测试。 */
  const [baselineOpen, setBaselineOpen] = useState(Boolean(props.initialBaselineOpen));
  /** 三种统一入口：按提交记录（默认）/ 按描述 / 治理测试套件。 */
  const [newMode, setNewMode] = useState<NewRunMode>(props.initialMode ?? 'git');
  const [newTitle, setNewTitle] = useState('');
  const [selections, setSelections] = useState<Selection[]>([]);
  /** 这次要跑的分析方向：按模式自动切换预设（默认代码探测 11 项；治理模式自动切治理 3 项）。 */
  const [newDirections, setNewDirections] = useState<string[]>(
    props.initialMode === 'governance' ? GOVERNANCE_DIRECTIONS : DEFAULT_PROBE_DIRECTIONS,
  );
  const [openFinding, setOpenFinding] = useState('');
  const [copied, setCopied] = useState('');
  const [stopNote, setStopNote] = useState('');

  const handleModeChange = useCallback((next: NewRunMode) => {
    setNewMode(next);
    setNewDirections(next === 'governance' ? GOVERNANCE_DIRECTIONS : DEFAULT_PROBE_DIRECTIONS);
  }, []);

  const stopRun = useCallback(async () => {
    try {
      const reply = (await act('pro-tester/stop', { sessionId })) as { stopped: number; children: number; errors: string[] } | undefined;
      if (!reply) return;
      setStopNote(`已停 ${reply.stopped}${reply.errors.length ? `（${reply.errors.length} 个没关掉）` : ''}`);
    } catch (failure) {
      setStopNote('停止失败');
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setTimeout(() => setStopNote(''), 3000);
  }, [act, sessionId, setError]);

  const copyReport = useCallback(async () => {
    try {
      const value = (await call('pro-tester/report', { sessionId })) as ReportCopyReply & { report: string };
      await navigator.clipboard.writeText(value.report);
      setCopied(reportCopyLabel(value));
    } catch (failure) {
      setCopied('复制失败');
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setTimeout(() => setCopied(''), 4000);
  }, [call, sessionId, setError]);

  const { repos, error: reposError, loading: loadingRepos, note: reposNote, load: loadRepos } = useRepos(call, cwd, sessionId, newMode === 'git', props.repos ?? null, setError);

  const toggleSelection = useCallback((selection: Selection) => {
    setSelections((current) => (current.some((item) => selectionKey(item) === selectionKey(selection)) ? current.filter((item) => selectionKey(item) !== selectionKey(selection)) : [...current, selection]));
  }, []);
  const toggleIn = (setter: Dispatch<SetStateAction<string[]>>) => (id: string) =>
    setter((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  const launchRun = useCallback(
    async (payload: Record<string, unknown>) => {
      const created = (await act('pro-tester/new', payload)) as { autoDispatch?: { started: boolean; reason?: string } } | undefined;
      if (created?.autoDispatch && !created.autoDispatch.started) {
        const reason = created.autoDispatch.reason ?? '未知原因';
        const hint = /suite-|未知.*策略|unknown.*strateg/i.test(reason) ? '（宿主可能仍是旧版，请重启 DSH 后重试）' : '';
        setError(`这次没自动开跑：${reason}${hint}`);
      }
      if (created) {
        setTab('directions');
        setSelections([]);
        setBaselineOpen(false);
      }
    },
    [act, setError],
  );

  const createRun = useCallback(async () => {
    const modeDefault = newMode === 'governance' ? GOVERNANCE_DIRECTIONS : DEFAULT_PROBE_DIRECTIONS;
    const isDefaultSelection = newDirections.length === modeDefault.length && modeDefault.every((id) => newDirections.includes(id));
    const strategies = isDefaultSelection ? {} : { strategies: newDirections };
    const payload =
      newMode === 'git'
        ? { mode: 'git', targets: selections, cwd, sessionId, ...strategies }
        : newMode === 'governance'
          ? { mode: 'governance', ...(newTitle.trim() ? { description: newTitle.trim() } : {}), cwd, sessionId, ...strategies }
          : { mode: 'describe', description: newTitle.trim(), cwd, sessionId, ...strategies };
    await launchRun(payload);
  }, [newMode, selections, newTitle, newDirections, cwd, sessionId, launchRun]);

  const startGovernanceFromDrawer = useCallback(async () => {
    await launchRun({ mode: 'governance', cwd, sessionId, strategies: GOVERNANCE_DIRECTIONS });
  }, [launchRun, cwd, sessionId]);

  const run = state?.run ?? null;
  const previousRunId = useRef(run?.id);
  useEffect(() => {
    if (previousRunId.current && !run?.id) {
      setNewMode('git');
      setNewDirections(DEFAULT_PROBE_DIRECTIONS);
    }
    previousRunId.current = run?.id;
  }, [run?.id]);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [run?.id]);

  const cards = useMemo(() => {
    const base = run ? scorecard(run) : { total: 0, verified: 0, static: 0, blockers: 0, verifiedShare: 1, byKind: {}, bySeverity: {} };
    return { ...base, commands: (run?.tasks ?? []).reduce((sum, task) => sum + task.commandsRun, 0) };
  }, [run]);
  const phaseIndex = run ? Math.max(0, PHASE_ORDER.indexOf(run.phase)) : 0;
  const checkStats = run ? checklistStats(run) : { total: 0, dismissed: 0, open: 0, fixed: 0, unfixed: 0, unclear: 0, obsolete: 0, checking: 0 };

  const active = Boolean(run && hasActiveTasks(run));
  const connection = state
    ? state.parallelism.available
      ? `并行可用 · ${state.parallelism.providers.join(' / ') || '已连接'}`
      : `不可并行：${state.parallelism.reason ?? '暂不可用'}`
    : '正在连接…';

  const tabButton = (id: Tab, label: string, badge?: number) => (
    <button
      key={id}
      id={`pt-tab-${id}`}
      type="button"
      role="tab"
      tabIndex={tab === id ? 0 : -1}
      onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = RUN_TABS.indexOf(id);
        const next = RUN_TABS[event.key === 'Home' ? 0 : event.key === 'End' ? RUN_TABS.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + RUN_TABS.length) % RUN_TABS.length]!;
        setTab(next);
        event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#pt-tab-${next}`)?.focus();
      }}
      aria-selected={tab === id}
      aria-controls="pt-tab-panel"
      className="pt-tab"
      onClick={() => setTab(id)}
    >
      <Icon name={id === 'process' ? 'clock' : id === 'directions' ? 'layers' : 'scan'} size={15} />
      {label}
      {badge !== undefined && badge > 0 && <span className="pt-tab-count">{badge}</span>}
    </button>
  );

  return (
    <div className="pt-app pt-embedded" aria-label="测试专家">
      <style>{`${PANEL_KEYFRAMES}${WORKSPACE_STYLE}`}</style>
      <header className="pt-topbar">
        <div className="pt-topbar-left">
          <span className="pt-brand"><Icon name="scan" size={16} />测试专家</span>
          <button
            type="button"
            className="pt-nav-button"
            aria-expanded={baselineOpen}
            aria-pressed={baselineOpen}
            onClick={() => setBaselineOpen((open) => !open)}
          >
            <Icon name="layers" size={15} />场景与套件基线
          </button>
        </div>
        <div className="pt-connection" role="status">
          <span className="pt-dot" style={{ background: state?.parallelism.available ? COLORS.ok : COLORS.warn }} />
          {connection}
        </div>
      </header>
      <main className="pt-main" ref={mainRef}>
        <div className={`pt-content${!run && !baselineOpen ? ' pt-setup-content' : ''}`}>
          {state?.host?.stale && (
            <details className="pt-alert pt-alert-warning">
              <summary style={{ cursor: 'pointer' }}>宿主半是旧代码：要重启 DSH 才生效</summary>
              <div style={{ marginTop: 8 }}>
                加载于 {new Date(state.host.loadedAt).toLocaleTimeString()}，产物 {state.host.diskMtime ? new Date(state.host.diskMtime).toLocaleTimeString() : '读不到'}。当前进程尚未加载最新构建。
              </div>
              <code>{state.host.bundlePath || '（读不到路径）'}</code>
            </details>
          )}
          {error && <div role="alert" className="pt-alert">{error}</div>}
          {baselineOpen && (
            <section className="pt-box pt-baseline-drawer" aria-label="场景与套件基线">
              <GovernancePanel
                call={call}
                cwd={cwd}
                sessionId={sessionId}
                state={baseline.state}
                onStateChange={baseline.setState}
                onReload={baseline.reload}
                busy={busy}
                mainWorking={agentWorking(state?.main?.status)}
                onStartGovernance={startGovernanceFromDrawer}
                onClose={() => setBaselineOpen(false)}
                onError={setError}
              />
            </section>
          )}
          {!run ? (
            <NewRunForm
              call={call}
              cwd={cwd}
              sessionId={sessionId}
              mode={newMode}
              onMode={handleModeChange}
              description={newTitle}
              onDescription={setNewTitle}
              directions={newDirections}
              onToggleDirection={toggleIn(setNewDirections)}
              onSelectPreset={setNewDirections}
              repos={repos}
              reposError={reposError}
              reposNote={reposNote}
              loadingRepos={loadingRepos}
              onLoadRepos={() => void loadRepos()}
              selections={selections}
              onToggle={toggleSelection}
              onSelectNone={() => setSelections([])}
              baseline={baseline.state}
              onBaselineChange={baseline.setState}
              onBaselineReload={baseline.reload}
              {...(props.initialStep !== undefined ? { initialStep: props.initialStep } : {})}
              busy={busy}
              onCreate={createRun}
            />
          ) : (
            <>
              <div className="pt-page-head pt-run-head">
                <div style={{ minWidth: 0 }}>
                  <div className="pt-run-status">{active ? '测试进行中' : '测试概览'}</div>
                  <h1 style={{ fontSize: 20, overflowWrap: 'anywhere' }}>{run.title}</h1>
                  <p className="pt-subtitle">{describeScope(run.scope)}{run.scope.claim ? ` · 要验：${run.scope.claim}` : ''}</p>
                </div>
                <div className="pt-toolbar">
                  <button type="button" onClick={() => void copyReport()} className="pt-button"><Icon name="file" size={14} />复制报告</button>
                  {active && <button type="button" disabled={busy} onClick={() => void stopRun()} className="pt-button pt-button-quiet" style={{ color: COLORS.bad }}>{stopNote || '停止'}</button>}
                  <button type="button" disabled={busy || active} onClick={() => void act('pro-tester/clear', { sessionId })} className="pt-button pt-button-quiet" title={active ? '请先停止当前任务' : '清空当前测试，回到新建界面'}>清空</button>
                </div>
              </div>
              {copied && <div role="status" className={isReportCopyWarning(copied) ? 'pt-alert' : 'pt-report-note'}>{copied}</div>}
              <div className="pt-run-summary" role="group" aria-label="执行概况">
                <button type="button" className="pt-summary-action" onClick={() => setTab('findings')}>发现 {cards.total}<Icon name="chevron" size={11} /></button>
                {chip(`${evidenceLevelLabel('verified')} ${cards.verified}`, COLORS.ok)}
                {chip(`${evidenceLevelLabel('static')} ${cards.static}`, COLORS.warn)}
                {cards.blockers > 0 && chip(`${severityLabel('blocker')} ${cards.blockers}`, COLORS.bad)}
                <span>探针 {latestAttempts(run).length}</span><span>命令 {cards.commands}</span>
              </div>
              <div className="pt-phases" role="list" aria-label="测试阶段">
                {PHASES.map((phase, index) => (
                  <div key={phase.id} role="listitem" className="pt-phase" title={phase.hint} aria-current={index === phaseIndex ? 'step' : undefined} data-state={index < phaseIndex ? 'done' : index === phaseIndex ? 'current' : 'pending'}>
                    <span className="pt-phase-dot">{index < phaseIndex ? <Icon name="check" size={12} /> : index + 1}</span><span>{phase.label}</span>
                  </div>
                ))}
              </div>
              <section className="pt-run-primary">
                <div className="pt-tabs" role="tablist" aria-label="测试详情">{tabButton('directions', '分析方向')}{tabButton('findings', '发现', checkStats.open + checkStats.unfixed)}{tabButton('process', '时间线')}</div>
                <div id="pt-tab-panel" role="tabpanel" aria-labelledby={`pt-tab-${tab}`}>
                  {tab === 'directions' && <DirectionBar run={run} busy={busy} sessionId={sessionId} act={act} />}
                  {tab === 'process' && <ProcessTab run={run} />}
                  {tab === 'findings' && <FindingsTab run={run} sessionId={sessionId} busy={busy} mainWorking={agentWorking(state?.main?.status)} error={error} act={act} openFinding={openFinding} onToggle={(id) => setOpenFinding((current) => (current === id ? '' : id))} />}
                </div>
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
