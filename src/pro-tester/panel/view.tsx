/**
 * 面板主体：**只读的观察面 + 少数动作**（新建 / 复制报告 / 清空）——状态本来就自动轮询，不需要「刷新」。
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
import { agentWorking, latestAttempts } from '../domain/run.js';
import { describeScope } from '../domain/scope.js';
import { ALL_DIRECTIONS, DirectionBar } from './direction-bar.js';
import { PHASES } from '../domain/run.js';
import { hasActiveTasks } from '../domain/run.js';
import { useRepos, useRunState } from './hooks.js';
import { isReportCopyWarning, reportCopyLabel, type ReportCopyReply } from './report-copy.js';
import { PHASE_ORDER } from './labels.js';
import { PANEL_KEYFRAMES, chip, secondaryButton } from './parts.js';
import { NewRunForm } from './new-run-form.js';
import { FindingsTab } from './tabs/findings.js';
import { GovernancePanel } from './governance.js';
import { ProcessTab } from './tabs/process.js';
import { COLORS } from './theme.js';
import { consumerId, sharedLog } from '../../utils/diag.js';
import { selectionKey, type PanelProps, type Selection } from './types.js';

type Tab = 'process' | 'findings';

export function ProTesterPanel(props: PanelProps) {
  const { call } = props;
  // 当前会话：**活读取**（面板开着时切会话也跟着切）；静态的 `cwd`/`sessionId` 是回退
  // （测试与截图直接喂值）。两者都没有时，仓库列表由宿主按 app 的 cwd 兜底。
  const liveSession = props.session?.() ?? {};
  const cwd = props.cwd ?? liveSession.cwd;
  const sessionId = props.sessionId ?? liveSession.id;
  const { state, error, busy, refresh, act, setError } = useRunState(call, sessionId, props.state ?? null);
  const [tab, setTab] = useState<Tab>(props.initialTab ?? 'process');
  /** 这次看的是哪项能力：探测（过程 / 发现）还是测试方案治理。入口只有「测试专家」这一个。 */
  const [capability, setCapability] = useState<'probe' | 'governance'>(props.initialCapability ?? 'probe');
  /** 两种入口：按提交记录（默认）/ 按描述。 */
  const [newMode, setNewMode] = useState<'git' | 'describe'>('git');
  const [newTitle, setNewTitle] = useState('');
  const [selections, setSelections] = useState<Selection[]>([]);
  /** 这次要跑哪些分析方向：默认全选（收窄是显式动作）。 */
  const [newDirections, setNewDirections] = useState<string[]>(ALL_DIRECTIONS);
  const [openFinding, setOpenFinding] = useState('');
  /** 报告不再是页签（内容与发现/方案重复）：留一个「复制报告」用于交付（贴进 PR / 工单）。 */
  const [copied, setCopied] = useState('');
  /** 「停止」的回执（点了之后显示"关了几个"；探测器自己会把状态翻成已中止）。 */
  const [stopNote, setStopNote] = useState('');
  const stopRun = useCallback(async () => {
    try {
      const reply = (await act('pro-tester/stop', { sessionId })) as { stopped: number; children: number; errors: string[] };
      setStopNote(`已停 ${reply.stopped}${reply.errors.length ? `（${reply.errors.length} 个没关掉）` : ''}`);
    } catch (failure) {
      setStopNote('停止失败');
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setTimeout(() => setStopNote(''), 3000);
  }, [act, sessionId, setError]);
  /** 「复制报告」：复制 Markdown，并如实说清落盘那一步（文案判据在 `panel/report-copy.ts`）。 */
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

  /** 两种入口共用一个"新建"：选了东西走提交记录，否则走描述（描述为空 = 模型自行判断）。 */
  const createRun = useCallback(async () => {
    const strategies = newDirections.length === ALL_DIRECTIONS.length ? {} : { strategies: newDirections };
    const payload = newMode === 'git' ? { mode: 'git', targets: selections, cwd, sessionId, ...strategies } : { mode: 'describe', description: newTitle.trim(), cwd, sessionId, ...strategies };
    // 新建 = 开始跑（宿主那边立刻派探针）。**没跑起来就要在面板上说**：原因同时记在 run 的时间线里，
    // 但刚点完那一刻最该看到它的地方是这里。
    const created = (await act('pro-tester/new', payload)) as { autoDispatch?: { started: boolean; reason?: string } } | undefined;
    if (created?.autoDispatch && !created.autoDispatch.started) setError(`这次没自动开跑：${created.autoDispatch.reason ?? '未知原因'}`);
    setSelections([]);
  }, [newMode, selections, newTitle, newDirections, cwd, sessionId, act, setError]);

  const run = state?.run ?? null;
  const cards = useMemo(() => {
    const base = run ? scorecard(run) : { total: 0, verified: 0, static: 0, blockers: 0, verifiedShare: 1, byKind: {}, bySeverity: {} };
    return { ...base, commands: (run?.tasks ?? []).reduce((sum, task) => sum + task.commandsRun, 0) };
  }, [run]);
  const phaseIndex = run ? Math.max(0, PHASE_ORDER.indexOf(run.phase)) : 0;
  const checkStats = run ? checklistStats(run) : { total: 0, dismissed: 0, open: 0, fixed: 0, unfixed: 0, unclear: 0, obsolete: 0, checking: 0 };

  /** 能力级按钮（比页签重一档）。**不带徽标**：入口是"去哪一项能力"，数字属于那一项能力自己的抬头。 */
  const capabilityButton = (id: 'probe' | 'governance', label: string) => (
    <button key={id} type="button" onClick={() => setCapability(id)} style={{ background: capability === id ? COLORS.accent : 'transparent', border: `1px solid ${capability === id ? COLORS.accent : '#ffffff2a'}`, color: capability === id ? '#0b0f14' : COLORS.muted, borderRadius: 6, padding: '3px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>{label}</button>
  );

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
      {/* 会动的两样东西（核验中的呼吸点、按钮上的转圈）的关键帧：整个面板注入一次（见 parts.tsx）。 */}
      <style>{PANEL_KEYFRAMES}</style>
      {/*
        **宿主半是不是旧代码**：客户端半有 HMR、宿主半是被 import 一次的普通模块——改了宿主不重启 DSH，
        面板就会对着旧行为显示新界面（真事故：复核分批都改好了，面板看着还是"只派一批"）。
        这一条不能只写在日志里，必须在界面上说出来。
      */}
      {state?.host?.stale && (
        <div style={{ marginBottom: 8, padding: '6px 8px', borderRadius: 6, border: `1px solid ${COLORS.warn}66`, color: COLORS.warn, fontSize: 11, lineHeight: 1.5 }}>
          宿主半是旧代码：磁盘上的产物比它加载时新（加载于 {new Date(state.host.loadedAt).toLocaleTimeString()}，
          产物 {state.host.diskMtime ? new Date(state.host.diskMtime).toLocaleTimeString() : '读不到'}）——
          改完宿主半**要重启 DSH 才生效**；在你重启之前，这个面板上的探针与复核跑的还是进程里那份旧构建。
          <br />
          进程里这一份是：<code>{state.host.bundlePath || '（读不到路径）'}</code>
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>测试专家</strong>
        <span style={{ color: COLORS.muted, fontSize: 11 }}>
          {state ? (state.parallelism.available ? `并行可用（${state.parallelism.providers.join('/') || '—'}）` : `不可并行：${state.parallelism.reason ?? ''}`) : '读取中…'}
        </span>
        <span style={{ flex: 1 }} />
        {run && (
          <button type="button" onClick={() => void copyReport()} style={{ ...secondaryButton, color: copied === '复制失败' || copied.startsWith('已复制，但') ? COLORS.bad : COLORS.muted }}>
            {copied || '复制报告'}
          </button>
        )}
        {/* 「停止」只在**有活干的时候**出现（探测中 / 核验中）：它是急停，不是常驻按钮。
            探测与校验共用这一颗（宿主把在跑/排队的任务都落成 aborted，并把所有子代理关掉）。 */}
        {run && hasActiveTasks(run) && (
          <button type="button" onClick={() => void stopRun()} style={{ ...secondaryButton, color: COLORS.bad }}>
            {stopNote || '停止'}
          </button>
        )}
        {run && (
          <button type="button" disabled={busy} onClick={() => void act('pro-tester/clear', { sessionId })} style={secondaryButton}>
            清空
          </button>
        )}
      </div>

      {error && <div style={{ marginTop: 8, padding: 8, border: `1px solid ${COLORS.bad}66`, borderRadius: 6, color: COLORS.bad, fontSize: 12 }}>{error}</div>}
      {/* 两项能力（同级，入口只有测试专家这一个）：切换在最外层——治理按仓库存，没有 run 也要能进。 */}
      <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
        {capabilityButton('probe', '探测')}
        {capabilityButton('governance', '测试方案治理')}
      </div>

      {capability === 'governance' ? (
        <div style={{ marginTop: 8 }}>
          <GovernancePanel call={props.call} cwd={props.cwd} sessionId={sessionId} busy={busy} mainWorking={agentWorking(state?.main?.status)} onError={setError} />
        </div>
      ) : !run ? (
        <NewRunForm
          mode={newMode}
          onMode={setNewMode}
          description={newTitle}
          onDescription={setNewTitle}
          directions={newDirections}
          onToggleDirection={toggleIn(setNewDirections)}
          repos={repos}
          reposError={reposError}
          reposNote={reposNote}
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
              {chip(`探针 ${latestAttempts(run).length}`, COLORS.muted)}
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

          <DirectionBar run={run} busy={busy} sessionId={sessionId} act={act} />

          {capability === 'probe' && (
            <div style={{ display: 'flex', gap: 4, marginTop: 8, flexWrap: 'wrap' }}>{tabButton('process', '过程')}{tabButton('findings', '发现', checkStats.open + checkStats.unfixed)}</div>
          )}

          <div style={{ flex: 1, minHeight: 0, overflow: 'auto', marginTop: 8, paddingRight: 2 }}>
            {capability === 'probe' && tab === 'process' && <ProcessTab run={run} />}

            {capability === 'probe' && tab === 'findings' && (
              <FindingsTab
                run={run}
                sessionId={sessionId}
                busy={busy}
                mainWorking={agentWorking(state?.main?.status)}
                error={error}
                act={act}
                openFinding={openFinding}
                onToggle={(id) => setOpenFinding((current) => (current === id ? '' : id))}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
