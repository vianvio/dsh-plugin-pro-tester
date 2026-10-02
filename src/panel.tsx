/**
 * 右侧面板：把整个测试过程与状态完整画出来。
 *
 * 面板是**只读的观察面 + 两个动作**（新建/清空）：它不推导任何东西——阶段、任务状态、发现、证据
 * 都直接来自 run。这样面板与工具看到的永远是同一份事实（`router.ts` 的端点清单也只有一份）。
 *
 * 关于"完整展现"：五块按排查时的阅读顺序排——
 * 概览（现在什么状态）→ 阶段（走到哪了）→ 探针（并行跑的那些）→ 发现（含证据等级）→ 报告。
 * 阶段条读宿主给的 `PHASES`，所以"阶段"这个概念不会在两边各有一份定义。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dockStore } from '../vendor/plugin-shared/dock/dock-store.js';

export interface PanelEvidence {
  id: string;
  command: string;
  cwd?: string;
  exitCode?: number;
  output: string;
  truncated?: boolean;
  source: string;
  at: number;
}

export interface PanelFinding {
  id: string;
  title: string;
  kind: string;
  severity: string;
  area: string;
  where?: string;
  evidenceLevel: 'verified' | 'static';
  repro: string[];
  expected?: string;
  observed?: string;
  cause: string;
  fix?: string;
  test?: string;
  evidenceIds: string[];
  source: string;
  at: number;
}

export interface PanelTask {
  id: string;
  label: string;
  area: string;
  state: 'queued' | 'running' | 'ok' | 'failed' | 'aborted';
  provider: string;
  startedAt: number;
  endedAt?: number;
  summary?: string;
  findingIds: string[];
  evidenceIds: string[];
  commandsRun: number;
  error?: string;
}

export interface PanelRun {
  id: string;
  title: string;
  scope: { repo?: string; paths: string[]; claim?: string };
  phase: string;
  createdAt: number;
  updatedAt: number;
  tasks: PanelTask[];
  findings: PanelFinding[];
  evidence: PanelEvidence[];
  plan: { unit: string[]; e2e: string[] };
  events: { at: number; phase: string; message: string }[];
}

export interface PanelState {
  run: PanelRun | null;
  parallelism: { available: boolean; providers: string[]; reason?: string };
}

/** 一个仓库的可测内容（宿主扫出来的）。 */
export interface RepoScan {
  root: string;
  name: string;
  branch: string | null;
  uncommitted: { staged: number; unstaged: number; untracked: number; files: number; sample: string[] } | null;
  branches: { name: string; current: boolean; head: string; subject: string; date: string }[];
  commits: { sha: string; short: string; subject: string; author: string; date: string; refs?: string }[];
  error?: string;
}

/** 一个被勾选的测试目标。 */
export interface Selection {
  repo: string;
  kind: 'uncommitted' | 'commit' | 'branch';
  ref?: string;
}

const selectionKey = (selection: Selection): string => `${selection.repo}\u0000${selection.kind}\u0000${selection.ref ?? ''}`;

export const PANEL_ID = 'pro-tester';

const COLORS = {
  background: '#1b1d21',
  color: '#e6e6e6',
  border: '1px solid #ffffff1a',
  muted: '#9aa0a6',
  accent: '#4c9aff',
  ok: '#3fb950',
  warn: '#d29922',
  bad: '#f85149',
};

const PHASE_LABELS: Record<string, string> = { scout: '侦察', dispatch: '并行分派', verify: '验证', report: '报告', done: '完成' };
const PHASE_ORDER = ['scout', 'dispatch', 'verify', 'report', 'done'];
const SEVERITY_LABELS: Record<string, string> = { blocker: '阻塞', major: '重要', minor: '次要', nit: '细节' };
const KIND_LABELS: Record<string, string> = {
  bug: '实现错误',
  architecture: '架构·分层',
  implementation: '实现缺陷',
  duplication: '重复代码',
  'test-gap': '测试缺口',
  risk: '风险',
};
const TASK_LABELS: Record<PanelTask['state'], string> = { queued: '排队', running: '跑着', ok: '完成', failed: '失败', aborted: '中止' };

const severityColor = (severity: string): string =>
  severity === 'blocker' ? COLORS.bad : severity === 'major' ? COLORS.warn : COLORS.muted;

const chip = (label: string, color: string, title?: string) => (
  <span
    key={label}
    title={title}
    style={{ display: 'inline-block', padding: '1px 6px', marginRight: 4, borderRadius: 999, border: `1px solid ${color}66`, color, fontSize: 11, lineHeight: '16px' }}
  >
    {label}
  </span>
);

const section = (title: string, extra?: React.ReactNode) => (
  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', margin: '14px 0 6px' }}>
    <strong style={{ fontSize: 12, letterSpacing: 0.4, textTransform: 'uppercase', color: COLORS.muted }}>{title}</strong>
    {extra}
  </div>
);

/** 一条命令的输出：默认收起来，展开才看全文——面板是给人扫的，不是日志窗口。 */
function Output({ evidence }: { evidence: PanelEvidence }) {
  const [open, setOpen] = useState(false);
  const lines = evidence.output.split('\n');
  const preview = lines.slice(0, 6).join('\n');
  return (
    <div style={{ marginTop: 4 }}>
      <code style={{ fontSize: 11, color: COLORS.accent, wordBreak: 'break-all' }}>{evidence.command || '(没有命令)'}</code>
      {evidence.exitCode !== undefined && <span style={{ fontSize: 11, color: evidence.exitCode === 0 ? COLORS.muted : COLORS.bad }}> → exit {evidence.exitCode}</span>}
      <pre style={{ margin: '4px 0 0', padding: 8, background: '#00000040', borderRadius: 6, fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', maxHeight: open ? 420 : 96, overflow: 'auto' }}>
        {open ? evidence.output : preview}
      </pre>
      {(lines.length > 6 || evidence.truncated) && (
        <button type="button" onClick={() => setOpen((value) => !value)} style={{ background: 'transparent', border: 0, color: COLORS.accent, cursor: 'pointer', fontSize: 11, padding: 0 }}>
          {open ? '收起' : `展开${evidence.truncated ? '（原始输出曾被截断）' : ''}`}
        </button>
      )}
    </div>
  );
}

function FindingCard({ finding, evidence, open, onToggle }: { finding: PanelFinding; evidence: PanelEvidence[]; open: boolean; onToggle: () => void }) {
  const verified = finding.evidenceLevel === 'verified';
  const own = evidence.filter((item) => finding.evidenceIds.includes(item.id));
  return (
    <div style={{ border: `1px solid ${verified ? COLORS.ok + '55' : '#ffffff1a'}`, borderRadius: 8, padding: 10, marginBottom: 8, background: '#ffffff08' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          style={{ background: 'transparent', border: 0, color: COLORS.color, cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left', padding: 0, flex: 1 }}
        >
          {open ? '▾ ' : '▸ '}
          {finding.title}
        </button>
        {chip(verified ? '✅ 已跑过' : '⚠️ 仅静态', verified ? COLORS.ok : COLORS.warn, verified ? '有真跑过的命令与输出' : '只读过代码：属于怀疑，不是 bug 列表')}
      </div>
      <div style={{ marginTop: 4 }}>
        {chip(SEVERITY_LABELS[finding.severity] ?? finding.severity, severityColor(finding.severity))}
        {chip(KIND_LABELS[finding.kind] ?? finding.kind, COLORS.accent)}
        {chip(finding.area, COLORS.muted)}
        {finding.where && <code style={{ fontSize: 11, color: COLORS.muted }}>{finding.where}</code>}
      </div>
      {open && (
        <div style={{ marginTop: 8, fontSize: 12, lineHeight: 1.6 }}>
          {finding.repro.length > 0 && (
            <>
              <div style={{ color: COLORS.muted }}>复现</div>
              <ol style={{ margin: '2px 0 6px', paddingLeft: 18 }}>
                {finding.repro.map((step, index) => (
                  <li key={index}>
                    <code style={{ fontSize: 11 }}>{step}</code>
                  </li>
                ))}
              </ol>
            </>
          )}
          {finding.expected && (
            <div>
              <span style={{ color: COLORS.muted }}>期望：</span>
              {finding.expected}
            </div>
          )}
          {finding.observed && (
            <div>
              <span style={{ color: COLORS.muted }}>实际：</span>
              {finding.observed}
            </div>
          )}
          <div style={{ marginTop: 4 }}>
            <span style={{ color: COLORS.muted }}>根因：</span>
            {finding.cause}
          </div>
          {finding.fix && (
            <div style={{ marginTop: 4 }}>
              <span style={{ color: COLORS.muted }}>改法：</span>
              {finding.fix}
            </div>
          )}
          {finding.test && (
            <div style={{ marginTop: 4 }}>
              <span style={{ color: COLORS.muted }}>能抓住它的测试：</span>
              {finding.test}
            </div>
          )}
          {own.length > 0 && (
            <div style={{ marginTop: 6 }}>
              <div style={{ color: COLORS.muted }}>证据（{own.length} 条）</div>
              {own.map((item) => (
                <Output key={item.id} evidence={item} />
              ))}
            </div>
          )}
          {!verified && <div style={{ marginTop: 6, color: COLORS.warn, fontSize: 11 }}>这条还没有跑过的证据：先构造输入跑一遍，再把它拿出去当结论。</div>}
        </div>
      )}
    </div>
  );
}

export interface PanelProps {
  call: (endpoint: string, payload?: unknown) => Promise<any>;
  /**
   * 已知的初始状态：先用它画一屏，再去问宿主。
   *
   * 两个用处：一是打开面板时不闪一下空白（上一次的状态通常还在手上），二是**让面板能被静态渲染**
   * ——服务端渲染不会跑 effect，没有这一项就只能测到空状态，而渲染崩掉（`run.findings` 上是
   * undefined 之类）恰恰是这类面板最常见的故障。
   */
  state?: PanelState | null;
  /** 当前会话的工作区：找仓库要按它找，不能按宿主进程的 cwd（那常常是 app 自己的目录）。 */
  cwd?: string;
  /** 已知的仓库列表（同 `state`：先画一屏，再去问宿主；也让面板能被静态渲染）。 */
  repos?: RepoScan[];
}

/** 面板主体。三个动作（新建 / 清空 / 刷新）之外全是只读展示。 */
export function ProTesterPanel(props: PanelProps) {
  const { call, state: initialState = null } = props;
  const [state, setState] = useState<PanelState | null>(initialState);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [openFinding, setOpenFinding] = useState<string>('');
  const [tab, setTab] = useState<'process' | 'findings' | 'plan' | 'report'>('process');
  const [report, setReport] = useState('');
  /** 两种入口：按提交记录（默认）/ 按描述。 */
  const [newMode, setNewMode] = useState<'git' | 'describe'>('git');
  const [newTitle, setNewTitle] = useState('');
  const [repos, setRepos] = useState<RepoScan[] | null>(props.repos ?? null);
  const [reposError, setReposError] = useState('');
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [selections, setSelections] = useState<Selection[]>([]);
  const live = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = (await call('pro-tester/state')) as PanelState;
      if (live.current) {
        setState(next);
        setError('');
      }
    } catch (failure) {
      if (live.current) setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call]);

  useEffect(() => {
    live.current = true;
    void refresh();
    // 有探针在跑时更快地刷：面板的价值就在于"现在在发生什么"。
    const running = state?.run?.tasks.some((task) => task.state === 'running' || task.state === 'queued');
    const timer = setInterval(() => void refresh(), running ? 1500 : 5000);
    return () => {
      live.current = false;
      clearInterval(timer);
    };
  }, [refresh, state?.run?.tasks]);

  const loadReport = useCallback(async () => {
    try {
      const value = (await call('pro-tester/report')) as { report: string };
      setReport(value.report);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [call]);

  useEffect(() => {
    if (tab === 'report') void loadReport();
  }, [tab, loadReport, state?.run?.updatedAt]);

  const run = state?.run ?? null;
  const cards = useMemo(() => {
    const findings = run?.findings ?? [];
    const verified = findings.filter((finding) => finding.evidenceLevel === 'verified');
    return {
      total: findings.length,
      verified: verified.length,
      static: findings.length - verified.length,
      blockers: findings.filter((finding) => finding.severity === 'blocker').length,
      commands: (run?.tasks ?? []).reduce((sum, task) => sum + task.commandsRun, 0),
    };
  }, [run]);

  const act = async (endpoint: string, payload?: unknown) => {
    setBusy(true);
    try {
      await call(endpoint, payload);
      await refresh();
      if (tab === 'report') await loadReport();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  /** 拉仓库列表：进入"按提交记录"这个模式时才拉（用户不一定用它，不白跑 git）。 */
  const loadRepos = useCallback(async () => {
    setLoadingRepos(true);
    try {
      const scan = (await call('pro-tester/repos', { cwd: props.cwd })) as { repos: RepoScan[] };
      setRepos(scan.repos ?? []);
      setReposError('');
    } catch (failure) {
      setReposError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoadingRepos(false);
    }
  }, [call, props.cwd]);

  useEffect(() => {
    if (newMode === 'git' && repos === null && !loadingRepos) void loadRepos();
  }, [newMode, repos, loadingRepos, loadRepos]);

  const toggleSelection = useCallback((selection: Selection) => {
    setSelections((current) => {
      const key = selectionKey(selection);
      return current.some((item) => selectionKey(item) === key)
        ? current.filter((item) => selectionKey(item) !== key)
        : [...current, selection];
    });
  }, []);

  /** 两种入口共用一个"新建"：选了东西走提交记录，否则走描述（描述为空 = 模型自行判断）。 */
  const createRun = useCallback(
    async () => {
      const payload =
        newMode === 'git'
          ? { mode: 'git', targets: selections, cwd: props.cwd }
          : { mode: 'describe', description: newTitle.trim(), cwd: props.cwd };
      await act('pro-tester/new', payload);
      setSelections([]);
    },
    [newMode, selections, newTitle, props.cwd, act],
  );

  const tabButton = (id: typeof tab, label: string, badge?: number) => (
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

  const phaseIndex = run ? Math.max(0, PHASE_ORDER.indexOf(run.phase)) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, padding: 12, fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>测试工程</strong>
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
            <div style={{ color: COLORS.muted, fontSize: 11, marginTop: 2 }}>
              {run.scope.paths.length ? run.scope.paths.join(' · ') : '范围未指定'}
              {run.scope.claim ? ` · 要验：${run.scope.claim}` : ''}
            </div>
            <div style={{ marginTop: 6 }}>
              {chip(`发现 ${cards.total}`, COLORS.accent)}
              {chip(`已验证 ${cards.verified}`, COLORS.ok)}
              {chip(`仅静态 ${cards.static}`, COLORS.warn)}
              {cards.blockers > 0 && chip(`阻塞 ${cards.blockers}`, COLORS.bad)}
              {chip(`命令 ${cards.commands}`, COLORS.muted)}
              {chip(`探针 ${run.tasks.length}`, COLORS.muted)}
            </div>
          </div>

          {/* 阶段条：走完了哪几步一眼可见 */}
          <div style={{ display: 'flex', gap: 4, marginTop: 10 }}>
            {PHASE_ORDER.slice(0, 4).map((phase, index) => (
              <div key={phase} style={{ flex: 1, textAlign: 'center' }}>
                <div style={{ height: 4, borderRadius: 2, background: index <= phaseIndex ? COLORS.accent : '#ffffff1f' }} />
                <div style={{ fontSize: 10, marginTop: 4, color: index <= phaseIndex ? COLORS.color : COLORS.muted }}>{PHASE_LABELS[phase]}</div>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 4, marginTop: 10, flexWrap: 'wrap' }}>
            {tabButton('process', '过程')}
            {tabButton('findings', '发现', cards.total)}
            {tabButton('plan', '方案', run.plan.unit.length + run.plan.e2e.length)}
            {tabButton('report', '报告')}
          </div>

          <div style={{ flex: 1, minHeight: 0, overflow: 'auto', marginTop: 8, paddingRight: 2 }}>
            {tab === 'process' && (
              <>
                {section('探针（并行）')}
                {run.tasks.length === 0 && <div style={{ color: COLORS.muted, fontSize: 12 }}>还没有派探针。让模型用 <code>tester_dispatch</code> 按模块并行跑。</div>}
                {run.tasks.map((task) => (
                  <div key={task.id} style={{ border: `1px solid #ffffff1a`, borderRadius: 8, padding: 8, marginBottom: 6, background: '#ffffff08' }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
                      <span style={{ fontWeight: 600, fontSize: 12 }}>{task.label}</span>
                      <span style={{ flex: 1 }} />
                      {chip(
                        TASK_LABELS[task.state],
                        task.state === 'ok' ? COLORS.ok : task.state === 'failed' ? COLORS.bad : task.state === 'running' ? COLORS.accent : COLORS.muted,
                      )}
                    </div>
                    <div style={{ color: COLORS.muted, fontSize: 11, marginTop: 3 }}>
                      {task.area} · {task.provider} · {task.commandsRun} 条命令 · {task.findingIds.length} 条发现
                      {task.endedAt ? ` · ${Math.round((task.endedAt - task.startedAt) / 1000)}s` : ''}
                    </div>
                    {task.summary && <div style={{ fontSize: 11, marginTop: 4 }}>{task.summary}</div>}
                    {task.error && <div style={{ fontSize: 11, marginTop: 4, color: COLORS.bad }}>{task.error}</div>}
                  </div>
                ))}
                {section('时间线')}
                <div style={{ fontSize: 11, color: COLORS.muted }}>
                  {[...run.events]
                    .slice(-60)
                    .reverse()
                    .map((event, index) => (
                      <div key={index} style={{ display: 'flex', gap: 6, padding: '2px 0' }}>
                        <span style={{ minWidth: 54, color: '#ffffff55' }}>{new Date(event.at).toISOString().slice(11, 19)}</span>
                        <span style={{ minWidth: 52, color: COLORS.accent }}>{PHASE_LABELS[event.phase] ?? event.phase}</span>
                        <span style={{ flex: 1 }}>{event.message}</span>
                      </div>
                    ))}
                </div>
              </>
            )}

            {tab === 'findings' && (
              <>
                {section(
                  `发现（${cards.total}）`,
                  <span style={{ fontSize: 11, color: COLORS.muted }}>已验证 {cards.verified} · 仅静态 {cards.static}</span>,
                )}
                {cards.static > 0 && (
                  <div style={{ fontSize: 11, color: COLORS.warn, marginBottom: 8 }}>
                    "仅静态"是只读过代码的怀疑，**不是 bug 列表**：拿去改之前先跑一遍。
                  </div>
                )}
                {run.findings.length === 0 && <div style={{ color: COLORS.muted, fontSize: 12 }}>还没有记录发现。</div>}
                {[...run.findings]
                  .sort((left, right) => {
                    const order = ['blocker', 'major', 'minor', 'nit'];
                    const severity = order.indexOf(left.severity) - order.indexOf(right.severity);
                    if (severity !== 0) return severity;
                    return (left.evidenceLevel === 'verified' ? 0 : 1) - (right.evidenceLevel === 'verified' ? 0 : 1);
                  })
                  .map((finding) => (
                    <FindingCard
                      key={finding.id}
                      finding={finding}
                      evidence={run.evidence}
                      open={openFinding === finding.id}
                      onToggle={() => setOpenFinding((current) => (current === finding.id ? '' : finding.id))}
                    />
                  ))}
              </>
            )}

            {tab === 'plan' && (
              <>
                {section(`单元测试（${run.plan.unit.length}）`)}
                {run.plan.unit.length === 0 ? <div style={{ color: COLORS.muted, fontSize: 12 }}>还没记：用 <code>tester_plan</code> 补。</div> : (
                  <ol style={{ paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
                    {run.plan.unit.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ol>
                )}
                {section(`端到端（${run.plan.e2e.length}）`)}
                {run.plan.e2e.length === 0 ? <div style={{ color: COLORS.muted, fontSize: 12 }}>还没记。</div> : (
                  <ol style={{ paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
                    {run.plan.e2e.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ol>
                )}
              </>
            )}

            {tab === 'report' && (
              <>
                {section('报告', <button type="button" onClick={() => void loadReport()} style={{ background: 'transparent', border: `1px solid #ffffff33`, color: COLORS.muted, borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}>重新生成</button>)}
                <pre style={{ margin: 0, padding: 8, background: '#00000040', borderRadius: 6, fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{report || '（还没生成：切到这个页签会自动生成一份）'}</pre>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * 新建一次测试：**两种入口**，界面上一眼分得开。
 *
 * * **按提交记录**（默认）：仓库 → 未提交改动 / 分支 / 提交，多选。多个仓库就分开几棵树。
 *   选中的东西会被宿主**展开**成"哪些提交、哪些文件"，探针拿到的就是这个范围——
 *   这就是"测试要有来源"。
 * * **按描述**：一句话描述；**留空 = 模型自行判断范围**（界面上把这件事说出来，而不是让它看起来
 *   像忘了填）。
 *
 * 为什么默认第一条：一上来就问"测什么"是在要求用户替模型做范围判断，而提交记录已经把范围写在
 * 那里了——未提交的改动、刚提的那几次、还没合的分支，这些就是最该测的东西。
 */
function NewRunForm({
  mode, onMode, description, onDescription, repos, reposError, loadingRepos, onLoadRepos, selections, onToggle, onSelectNone, busy, onCreate,
}: {
  mode: 'git' | 'describe';
  onMode: (mode: 'git' | 'describe') => void;
  description: string;
  onDescription: (value: string) => void;
  repos: RepoScan[] | null;
  reposError: string;
  loadingRepos: boolean;
  onLoadRepos: () => void;
  selections: Selection[];
  onToggle: (selection: Selection) => void;
  onSelectNone: () => void;
  busy: boolean;
  onCreate: () => Promise<void>;
}) {
  const modeTab = (id: 'git' | 'describe', label: string, hint: string) => (
    <button
      key={id}
      type="button"
      title={hint}
      onClick={() => onMode(id)}
      style={{
        background: mode === id ? '#ffffff14' : 'transparent',
        border: `1px solid ${mode === id ? COLORS.accent + '99' : '#ffffff22'}`,
        color: mode === id ? COLORS.color : COLORS.muted,
        borderRadius: 6,
        padding: '4px 10px',
        fontSize: 12,
        cursor: 'pointer',
        fontWeight: mode === id ? 600 : 400,
      }}
    >
      {label}
    </button>
  );

  const row = (key: string, label: string, sub: string, checked: boolean, onToggleRow: () => void) => (
    <label key={key} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', padding: '3px 0', cursor: 'pointer' }}>
      <input type="checkbox" checked={checked} onChange={onToggleRow} style={{ marginTop: 3 }} />
      <span style={{ fontSize: 12, lineHeight: 1.5 }}>
        {label}
        <span style={{ color: COLORS.muted, fontSize: 11 }}> {sub}</span>
      </span>
    </label>
  );

  const group = (title: string, children: React.ReactNode) => (
    <div style={{ marginTop: 6 }}>
      <div style={{ fontSize: 11, color: COLORS.muted, letterSpacing: 0.3 }}>{title}</div>
      {children}
    </div>
  );

  const selected = new Set(selections.map(selectionKey));
  const canCreate = mode === 'describe' ? true : selections.length > 0;

  return (
    <div style={{ marginTop: 14, fontSize: 12, lineHeight: 1.7, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <p style={{ margin: '0 0 8px', color: COLORS.muted }}>还没有测试。选一种入口，然后让模型按 pro-tester 的方法跑：先侦察，再并行派探针，每条发现都要有跑过的证据。</p>
      <div style={{ display: 'flex', gap: 6 }}>
        {modeTab('git', '按提交记录', '从未提交的改动开始，列出仓库/分支/提交让你多选')}
        {modeTab('describe', '按描述', '一句话说测什么；留空就是让模型自行判断范围')}
      </div>

      {mode === 'git' ? (
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', marginTop: 8, paddingRight: 2 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ color: COLORS.muted, fontSize: 11 }}>
              {loadingRepos ? '正在读提交记录…' : repos ? `${repos.length} 个仓库${repos.some((repo) => repo.uncommitted) ? '，有未提交改动' : ''}` : '还没读'}
            </span>
            <span style={{ flex: 1 }} />
            {selections.length > 0 && (
              <button type="button" onClick={onSelectNone} style={{ background: 'transparent', border: 0, color: COLORS.accent, fontSize: 11, cursor: 'pointer', padding: 0 }}>
                清空选择（{selections.length}）
              </button>
            )}
            <button type="button" onClick={onLoadRepos} style={{ background: 'transparent', border: `1px solid #ffffff33`, color: COLORS.muted, borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}>
              重新读
            </button>
          </div>
          {reposError && <div style={{ marginTop: 6, color: COLORS.bad, fontSize: 11 }}>{reposError}</div>}
          {repos?.length === 0 && <div style={{ marginTop: 8, color: COLORS.muted, fontSize: 11 }}>这个工作区里没找到 git 仓库。可以改用「按描述」。</div>}
          {repos?.map((repo) => (
            <div key={repo.root} style={{ border: `1px solid #ffffff1a`, borderRadius: 8, padding: 8, marginTop: 8, background: '#ffffff08' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                <strong style={{ fontSize: 12 }}>{repo.name}</strong>
                <span style={{ color: COLORS.muted, fontSize: 11 }}>{repo.branch ? `当前 ${repo.branch}` : 'detached HEAD'}</span>
              </div>
              {repo.error && <div style={{ color: COLORS.warn, fontSize: 11, marginTop: 4 }}>{repo.error}</div>}

              {group(
                '未提交改动',
                repo.uncommitted
                  ? row(
                      `${repo.root}-uncommitted`,
                      `未提交的 ${repo.uncommitted.files} 个文件`,
                      `已暂存 ${repo.uncommitted.staged} · 未暂存 ${repo.uncommitted.unstaged} · 未跟踪 ${repo.uncommitted.untracked}${repo.uncommitted.sample.length ? ` · ${repo.uncommitted.sample.slice(0, 3).join(', ')}` : ''}`,
                      selected.has(selectionKey({ repo: repo.root, kind: 'uncommitted' })),
                      () => onToggle({ repo: repo.root, kind: 'uncommitted' }),
                    )
                  : <div style={{ fontSize: 11, color: COLORS.muted }}>工作区是干净的</div>,
              )}

              {repo.branches.length > 0 &&
                group(
                  '分支',
                  repo.branches.slice(0, 12).map((branch) =>
                    row(
                      `${repo.root}-branch-${branch.name}`,
                      branch.name,
                      `${branch.current ? '（当前）' : ''}${branch.head} · ${branch.subject.slice(0, 40)} · ${branch.date}`,
                      selected.has(selectionKey({ repo: repo.root, kind: 'branch', ref: branch.name })),
                      () => onToggle({ repo: repo.root, kind: 'branch', ref: branch.name }),
                    ),
                  ),
                )}

              {repo.commits.length > 0 &&
                group(
                  '历史提交',
                  repo.commits.slice(0, 15).map((commit) =>
                    row(
                      `${repo.root}-commit-${commit.sha}`,
                      `${commit.short} ${commit.subject.slice(0, 50)}`,
                      `${commit.author} · ${commit.date}${commit.refs ? ` · ${commit.refs}` : ''}`,
                      selected.has(selectionKey({ repo: repo.root, kind: 'commit', ref: commit.sha })),
                      () => onToggle({ repo: repo.root, kind: 'commit', ref: commit.sha }),
                    ),
                  ),
                )}
            </div>
          ))}
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          <input
            aria-label="这次测什么"
            placeholder="这次测什么（例：换模型的上下文交接）；留空 = 模型自行判断"
            value={description}
            onChange={(event) => onDescription(event.target.value)}
            style={{ width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 6, border: `1px solid #ffffff33`, background: '#00000040', color: COLORS.color, fontSize: 12 }}
          />
          {!description.trim() && (
            <div style={{ marginTop: 6, fontSize: 11, color: COLORS.muted }}>
              没填描述 = **模型自行判断范围**：它会先说明自己看了哪些地方、为什么，再动手。
            </div>
          )}
        </div>
      )}

      <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
        <button
          type="button"
          disabled={busy || !canCreate}
          onClick={() => void onCreate()}
          style={{ background: COLORS.accent, border: 0, color: '#0b1220', borderRadius: 6, padding: '5px 12px', fontSize: 12, cursor: canCreate ? 'pointer' : 'default', fontWeight: 600, opacity: busy || !canCreate ? 0.5 : 1 }}
        >
          新建
        </button>
        <span style={{ fontSize: 11, color: COLORS.muted }}>
          {mode === 'git'
            ? selections.length
              ? `已选 ${selections.length} 项：会展开成具体提交与改动文件，探针按它跑`
              : '先勾一项（未提交改动 / 分支 / 提交）'
            : '也可以直接让模型开：tester_run'}
        </span>
      </div>
    </div>
  );
}

/** 面板从哪打开：输入框旁的一个按钮。 */
export function ProTesterToggle({ call, cwd }: { call: (endpoint: string, payload?: unknown) => Promise<any>; cwd?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) {
      dockStore.close(PANEL_ID);
      return;
    }
    // `cwd` 每次渲染都是新的（会话可切换），所以面板体里现读——它决定"按提交记录"那一栏列出谁。
    dockStore.set({ id: PANEL_ID, order: 30, title: '测试工程', render: () => <ProTesterPanel call={call} cwd={cwd} />, onClose: () => setOpen(false) }, true);
  }, [open, call, cwd]);
  useEffect(() => () => dockStore.close(PANEL_ID), []);
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label="打开测试工程面板"
      title="测试工程：并行探针 + 证据追踪 + 报告"
      onClick={() => setOpen((value) => !value)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        border: `1px solid ${open ? COLORS.accent : '#8885'}`,
        borderRadius: 18,
        padding: '5px 11px',
        fontSize: 12,
        color: open ? COLORS.accent : 'inherit',
        background: open ? `${COLORS.accent}10` : 'transparent',
        cursor: 'pointer',
      }}
    >
      🧪 测试
    </button>
  );
}
