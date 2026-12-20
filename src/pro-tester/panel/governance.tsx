/**
 * **场景与套件基线**（单入口内的统一基线视图/抽屉）：
 *
 * 1. 读 `.pro-tester/governance.json` 基线 + `.pro-tester/cases/` 实时磁盘盘点（不再维护 200+ 条影子台账）；
 * 2. 场景覆盖判据与数字走同一份 `isScenarioCovered` / `scenarioCoverRefs`，彻底消除"顶部 100%、卡片全黄缺口"；
 * 3. 「发起套件治理」直接走统一的「新建测试」流水线（`onStartGovernance` → `pro-tester/new` 带 `mode: 'governance'`），
 *    并行跑治理三方向 → 产出发现卡片 → 「开始修复」（fix-loop 监督）→ 「校验完成情况」。
 */
import { useEffect, useState } from 'react';
import {
  effectiveCoverPool,
  governanceSummary,
  isScenarioCovered,
  percent,
  scenarioCoverRefs,
  scenarioRateLabel,
  scenarioStats,
  type GovernanceSnapshot,
} from '../domain/governance.js';
import { governanceVerdicts } from '../domain/governance-verdicts.js';
import { caseScenarioIds, managedCases } from '../domain/governance-cases.js';
import { CaseCard } from './governance-cases.js';
import { useGovernance } from './hooks.js';
import { section } from './parts.js';
import { ScenarioFlow } from './scenario-flow.js';
import { COLORS, tint } from './theme.js';
import type { Call } from './types.js';

export interface GovernancePanelProps {
  call: Call;
  /** 受控治理快照（提供时由父组件单一持有，子组件不重复拉取，写回走 `onStateChange` / `onReload`）。 */
  state?: GovernanceSnapshot | null;
  onStateChange?: (next: GovernanceSnapshot) => void;
  onReload?: () => Promise<void> | void;
  initialTab?: 'scenarios' | 'cases';
  initialCaseFilter?: 'all' | 'e2e' | 'unit' | 'issues';
  cwd?: string;
  sessionId?: string;
  busy?: boolean;
  mainWorking?: boolean;
  /** 精简嵌入态（如新建测试步骤 1 的「治理测试套件」预览区，隐藏重复的启动按钮）。 */
  compact?: boolean;
  /** 发起统一的测试套件治理 run（走 `pro-tester/new` mode='governance'）。 */
  onStartGovernance?: () => Promise<void> | void;
  /** 收起抽屉（在顶栏抽屉态使用）。 */
  onClose?: () => void;
  onError?: (message: string) => void;
}

function metric(label: string, value: string, verdict: { ok: boolean; text: string; actual?: number }) {
  const color = verdict.actual === undefined ? COLORS.muted : verdict.ok ? COLORS.ok : COLORS.warn;
  return (
    <div key={label} className="pt-governance-metric" style={{ border: `1px solid ${COLORS.border}`, borderRadius: 8, padding: '6px 10px', minWidth: 120 }} title={verdict.text}>
      <div style={{ fontSize: 10, color: COLORS.muted }}>{label}</div>
      <div style={{ fontSize: 16, color, fontWeight: 600 }}>{value}</div>
      <div style={{ fontSize: 10, color: COLORS.muted, marginTop: 2 }}>{verdict.text}</div>
    </div>
  );
}

export function GovernancePanel(props: GovernancePanelProps) {
  const { call, cwd, sessionId, busy, mainWorking, compact, onStartGovernance, onClose, onError, onStateChange, onReload } = props;
  const controlled = props.state !== undefined || Boolean(onStateChange) || Boolean(onReload);
  const fetched = useGovernance(call, cwd, sessionId, !controlled);
  const state = props.state ?? fetched.state;
  const error = fetched.error;
  const reload = onReload ?? fetched.reload;
  const act = fetched.act;
  const updateState = onStateChange ?? fetched.setState;
  const [note, setNote] = useState('');
  const [tab, setTab] = useState<'scenarios' | 'cases'>(props.initialTab ?? 'scenarios');
  const [caseFilter, setCaseFilter] = useState<'all' | 'e2e' | 'unit' | 'issues'>(props.initialCaseFilter ?? 'all');
  const working = Boolean(busy) || Boolean(mainWorking);

  useEffect(() => {
    if (error) onError?.(error);
  }, [error, onError]);

  if (!state) {
    return (
      <>
        {section('场景与套件基线')}
        <div style={{ fontSize: 12, color: COLORS.muted }}>{error || '读取中…'}</div>
      </>
    );
  }

  const diskCases = state.suite?.cases;
  const stats = scenarioStats(state, diskCases);
  const summary = governanceSummary(state, diskCases);
  const verdicts = governanceVerdicts(state, diskCases);
  const coverPool = effectiveCoverPool(state, diskCases);
  const suite = state.suite;

  const decide = async (id: string, status: 'confirmed' | 'rejected') => {
    try {
      const next = (await act('pro-tester/scenario', { id, status, sessionId, cwd })) as GovernanceSnapshot & {
        retainedCases?: string[];
        unlinkErrors?: { path: string; reason: string }[];
      };
      updateState(next);
      if (status === 'confirmed') setNote('已确认场景，后续将追踪用例覆盖情况。');
      else if (next.unlinkErrors?.length) {
        const detail = next.unlinkErrors.map(item => `${item.path}（${item.reason}）`).join('、');
        setNote(`已移除场景，以下共享用例的文件头更新失败。请核对 ${detail}`);
      } else if (next.retainedCases?.length) {
        setNote(`已移除场景，保留共享用例并解除绑定。涉及 ${next.retainedCases.join('、')}`);
      } else setNote('已移除场景。');
    } catch (failure) {
      setNote(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const startGovernance = async () => {
    if (!onStartGovernance) return;
    try {
      await onStartGovernance();
    } catch (failure) {
      setNote(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const scenarioNameOf = (id?: string): string | undefined => (id ? state.scenarios.find((entry) => entry.id === id)?.name : undefined);
  const scenarioNamesOf = (item: { scenarioId?: string; scenarioIds?: readonly string[] }): string[] =>
    caseScenarioIds(item).map((id) => scenarioNameOf(id) ?? id);
  const hasCaseIssue = (c: {
    missingHeader: boolean;
    missingScenario?: boolean;
    invalidScenarios?: string[];
    zeroAsserts: boolean;
    fragment: boolean;
    weakAsserts?: boolean;
    misplaced?: boolean;
  }) =>
    c.missingHeader ||
    Boolean(c.missingScenario) ||
    Boolean(c.invalidScenarios?.length) ||
    c.zeroAsserts ||
    c.fragment ||
    Boolean(c.weakAsserts) ||
    Boolean(c.misplaced);
  const filteredDiskCases = (diskCases ?? []).filter((item) => {
    if (caseFilter === 'e2e') return item.kind === 'e2e';
    if (caseFilter === 'unit') return item.kind === 'unit';
    if (caseFilter === 'issues') return hasCaseIssue(item);
    return true;
  });
  const strayCount = suite ? (suite.strayTotal ?? suite.strayFiles.length) : 0;

  return (
    <div className="pt-baseline-body">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
        <div>
          <strong style={{ fontSize: 13 }}>场景与套件基线</strong>
          <span style={{ fontSize: 11, color: COLORS.muted, marginLeft: 8 }}>
            统一管理目录：<code>.pro-tester/cases/</code>（e2e / unit）
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {!compact && onStartGovernance && (
            <button type="button" disabled={working} onClick={() => void startGovernance()} className="pt-button pt-button-primary">
              {working ? '执行中…' : '发起套件治理'}
            </button>
          )}
          <button type="button" disabled={working} onClick={() => void reload()} className="pt-button pt-button-quiet">
            刷新
          </button>
          {onClose && (
            <button type="button" onClick={onClose} className="pt-button pt-button-quiet">
              收起
            </button>
          )}
        </div>
      </div>

      <div className="pt-governance-metrics">
        {metric('场景数量', `${stats.confirmed} / ${stats.total}`, { ok: verdicts.scenario.ok, text: verdicts.scenario.text, actual: stats.confirmed || undefined })}
        {metric('场景覆盖率', scenarioRateLabel(stats), { ok: verdicts.scenario.ok, text: verdicts.scenario.text, actual: stats.rate })}
        {metric('端到端覆盖率', percent(summary.e2e), verdicts.e2e)}
        {metric('总覆盖率', percent(summary.total), verdicts.total)}
      </div>

      <div style={{ fontSize: 11, color: COLORS.muted, marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
        <span>
          目标：已确认场景全覆盖 · 端到端 ≥70% · 总覆盖 ≥85%
        </span>
        {suite ? (
          <span>
            <code>.pro-tester/cases/</code>：{suite.cases.length} 个文件（e2e {suite.e2e} / unit {suite.unit}）
            {suite.overlaps.length ? ` · 重复/碎片 ${suite.overlaps.length} 组` : ''}
            {suite.missingHeaders ? ` · 缺 @purpose ${suite.missingHeaders}` : ''}
            {suite.missingScenarios ? ` · 缺 @scenario ${suite.missingScenarios}` : ''}
            {suite.invalidScenarios ? ` · 无效 @scenario ${suite.invalidScenarios}` : ''}
            {strayCount ? ` · 野生残留 ${strayCount}` : ''}
          </span>
        ) : (
          <span>用例：{summary.cases} 条（可运行 {summary.runnableCases} 条）</span>
        )}
      </div>
      {note && <div style={{ fontSize: 11, color: COLORS.accent, marginTop: 6 }}>{note}</div>}

      <div className="pt-tabs" style={{ marginTop: 14 }}>
        {(['scenarios', 'cases'] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            className="pt-tab"
            style={{ color: tab === id ? COLORS.accent : COLORS.muted, borderBottomColor: tab === id ? COLORS.accent : 'transparent' }}
            onClick={() => setTab(id)}
          >
            {id === 'scenarios' ? `核心场景（${stats.total}）` : `受管套件（${suite ? suite.cases.length : summary.cases}）`}
          </button>
        ))}
      </div>

      {tab === 'cases' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
          {suite && strayCount > 0 && (
            <div style={{ fontSize: 11, color: COLORS.warn, padding: '8px 10px', borderRadius: 8, border: `1px solid ${tint(COLORS.warn, 35)}`, background: tint(COLORS.warn, 5) }}>
              检测到 {strayCount} 个 <code>.pro-tester/</code> 野生残留：{suite.strayFiles.slice(0, 8).join('、')}
              {strayCount > 8 ? ` 等共 ${strayCount} 项` : ''}——发起套件治理可统一核查并清理。
            </div>
          )}
          {suite && suite.overlaps.length > 0 && (
            <div style={{ fontSize: 11, padding: '8px 10px', borderRadius: 8, border: `1px solid ${tint(COLORS.accent, 25)}`, background: tint(COLORS.accent, 4), display: 'flex', flexDirection: 'column', gap: 4 }}>
              <strong style={{ fontSize: 11, color: COLORS.accent }}>重复 / 碎片整合候选（{suite.overlaps.length} 组）</strong>
              {suite.overlaps.slice(0, 6).map((group, index) => (
                <div key={`${group.anchor}-${index}`} style={{ color: COLORS.muted }}>
                  • {group.why}（<code>{group.anchor}</code>）：{group.files.join('、')}
                </div>
              ))}
            </div>
          )}
          {suite && suite.cases.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(
                [
                  ['all', `全部 ${suite.cases.length}`],
                  ['e2e', `端到端 ${suite.e2e}`],
                  ['unit', `单测 ${suite.unit}`],
                  ['issues', `需规范 ${suite.cases.filter((c) => hasCaseIssue(c)).length}`],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" className="pt-filter-pill" aria-pressed={caseFilter === id} onClick={() => setCaseFilter(id)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {suite ? (
            filteredDiskCases.length === 0 ? (
              <div style={{ fontSize: 12, color: COLORS.muted, lineHeight: 1.7 }}>
                {suite.cases.length === 0
                  ? '`.pro-tester/cases/` 下还没有正式用例。发起「治理测试套件」或日常修复收编回归用例时，会统一按 `e2e/` 与 `unit/` 规范沉淀到这里。'
                  : '当前筛选下没有用例文件。'}
              </div>
            ) : (
              filteredDiskCases.map((item) => {
                const names = scenarioNamesOf(item);
                return <CaseCard key={item.path} item={item} {...(names.length ? { scenarioNames: names } : {})} />;
              })
            )
          ) : managedCases(state).length === 0 ? (
            <div style={{ fontSize: 12, color: COLORS.muted, lineHeight: 1.7 }}>
              还没有登记用例。发起「治理测试套件」盘点 <code>.pro-tester/cases/</code> 并统一整合规范。
            </div>
          ) : (
            managedCases(state).map((item) => {
              const names = scenarioNamesOf(item);
              return <CaseCard key={item.id} item={item} {...(names.length ? { scenarioNames: names } : {})} />;
            })
          )}
        </div>
      ) : (
        <div style={{ marginTop: 10 }}>
          {stats.total === 0 ? (
            <div style={{ fontSize: 12, color: COLORS.muted, lineHeight: 1.7 }}>
              还没有场景。发起「治理测试套件」让并行探针梳理这份仓库的业务主链路——**候选会逐条等你拍板**，确认过的才会进入覆盖验收。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {state.scenarios.map((scenario) => {
                const refs = scenarioCoverRefs(scenario, coverPool);
                const gap = scenario.status === 'confirmed' && !isScenarioCovered(scenario, coverPool);
                return (
                  <ScenarioFlow
                    key={scenario.id}
                    scenario={scenario}
                    gap={gap}
                    coveredRefs={refs}
                    actions={
                      scenario.status === 'proposed' ? (
                        <span style={{ display: 'flex', gap: 6 }}>
                          <button type="button" disabled={working} onClick={() => void decide(scenario.id, 'confirmed')} style={{ background: COLORS.primary, color: COLORS.onPrimary, border: 0, borderRadius: 6, padding: '2px 8px', fontSize: 10, cursor: 'pointer' }}>
                            这条要做
                          </button>
                          <button type="button" disabled={working} onClick={() => void decide(scenario.id, 'rejected')} style={{ background: 'transparent', border: `1px solid ${COLORS.border}`, color: COLORS.muted, borderRadius: 6, padding: '2px 8px', fontSize: 10, cursor: 'pointer' }}>
                            不需要
                          </button>
                        </span>
                      ) : undefined
                    }
                  />
                );
              })}
            </div>
          )}
          {stats.gaps.length > 0 && (
            <div style={{ fontSize: 11, color: COLORS.warn, marginTop: 8 }}>
              缺口 {stats.gaps.length} 个：{stats.gaps.map((item) => item.name).join('、')}——发起「治理测试套件」逐条补齐到 <code>.pro-tester/cases/e2e/</code>。
            </div>
          )}
        </div>
      )}
    </div>
  );
}
