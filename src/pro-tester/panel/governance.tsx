/**
 * 「测试方案治理」：测试专家的**第二项能力**（与「探测」同一级，入口仍在测试专家里）。
 *
 * 它治的是**当前仓库的测试资产**（不是某一次 run）：反复探测会让用例越堆越多，而"覆盖了什么"
 * 没人管。所以这一页看四件事 + 一件事：
 *
 * * 四个数：场景数量、场景覆盖率、端到端覆盖率、总覆盖率（后两个来自真跑过的命令）；
 * * 场景流程：每条业务链路画成步骤流（`scenario-flow.tsx`），缺口场景一眼可见；
 * * **开始治理**：和「开始修复」同一条链路——把目标说明注入主对话并唤醒，过程中与用户确认。
 *
 * 取数走 `pro-tester/governance`（按仓库；`cwd` 由面板带过来，判据与探测那一侧同源）。
 * 没有 run 也能用：治理不依赖某一次测试。
 */
import { useEffect, useState } from 'react';
import {
  governanceSummary,
  governanceVerdicts,
  percent,
  scenarioRateLabel,
  scenarioStats,
  type GovernanceState,
} from '../domain/governance.js';
import { caseStats } from '../domain/governance-cases.js';
import { CaseCard } from './governance-cases.js';
import { useGovernance } from './hooks.js';
import { section } from './parts.js';
import { ScenarioFlow } from './scenario-flow.js';
import { COLORS } from './theme.js';
import type { Call } from './types.js';

export interface GovernancePanelProps {
  call: Call;
  /** 已知的一份治理状态（测试静态渲染用；给了就不去取数）。 */
  state?: GovernanceState;
  cwd?: string;
  sessionId?: string;
  /** 主对话正在干活 / 这次动作在飞：按钮进 loading（与「开始修复」同款）。 */
  busy?: boolean;
  mainWorking?: boolean;
  onError?: (message: string) => void;
}

/** 一个数字 + 判词：达标绿、没达标黄、没测灰。 */
function metric(label: string, value: string, verdict: { ok: boolean; text: string; actual?: number }) {
  const color = verdict.actual === undefined ? COLORS.muted : verdict.ok ? COLORS.ok : COLORS.warn;
  return (
    <div key={label} style={{ border: '1px solid #ffffff1a', borderRadius: 8, padding: '6px 10px', minWidth: 120 }} title={verdict.text}>
      <div style={{ fontSize: 10, color: COLORS.muted }}>{label}</div>
      <div style={{ fontSize: 16, color, fontWeight: 600 }}>{value}</div>
      <div style={{ fontSize: 10, color: COLORS.muted, marginTop: 2 }}>{verdict.text}</div>
    </div>
  );
}

export function GovernancePanel(props: GovernancePanelProps) {
  const { call, cwd, sessionId, busy, mainWorking, onError } = props;
  const fetched = useGovernance(call, cwd, sessionId);
  // 给了 `state` 就用它（静态渲染/截图），否则用取回来的那一份。
  const state = props.state ?? fetched.state;
  const error = fetched.error;
  const reload = fetched.reload;
  const act = fetched.act;
  const setState = fetched.setState;
  const [note, setNote] = useState('');
  const [tab, setTab] = useState<'scenarios' | 'cases'>('scenarios');
  const working = Boolean(busy) || Boolean(mainWorking);

  useEffect(() => {
    if (error) onError?.(error);
  }, [error, onError]);

  if (!state) {
    return (
      <>
        {section('测试方案治理')}
        <div style={{ fontSize: 12, color: COLORS.muted }}>{error || '读取中…'}</div>
      </>
    );
  }

  const stats = scenarioStats(state);
  const summary = governanceSummary(state);
  const verdicts = governanceVerdicts(state);
  const cases = caseStats(state);

  /** 场景确认 / 不要：直接改状态（不必绕模型——"要不要做"是人的判断，点一下就该生效）。 */
  const decide = async (id: string, status: 'confirmed' | 'rejected') => {
    try {
      const next = (await act('pro-tester/scenario', { id, status, sessionId, cwd })) as GovernanceState;
      setState(next);
      setNote(status === 'confirmed' ? '已确认：这条要做，缺口里会盯住它。' : '已记下"不需要"。');
    } catch (failure) {
      setNote(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const govern = async () => {
    try {
      const reply = (await act('pro-tester/govern', { sessionId, cwd })) as { woke?: boolean; pending?: number; gaps?: number };
      setNote(
        `已把治理目标投进主对话${reply.woke === false ? '（但它不会自己开始，去说一句）' : ''}：待确认 ${reply.pending ?? 0} 个场景、缺口 ${reply.gaps ?? 0} 个。`,
      );
    } catch (failure) {
      setNote(failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <>
      {section(`测试方案治理 · ${state.repo.split('/').slice(-1)[0] || state.repo}`)}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {metric('场景数量', `${summary.scenarioCount}（已确认 ${summary.confirmed}）`, verdicts.scenario)}
        {metric('场景覆盖率', scenarioRateLabel(stats), verdicts.scenario)}
        {metric('端到端覆盖率', percent(summary.e2e), verdicts.e2e)}
        {metric('总覆盖率', percent(summary.total), verdicts.total)}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={working}
          onClick={() => void govern()}
          style={{ background: COLORS.accent, color: '#0b0f14', border: 0, borderRadius: 6, padding: '4px 10px', fontSize: 11, cursor: working ? 'default' : 'pointer', opacity: working ? 0.6 : 1 }}
        >
          {working ? '治理中…' : '开始治理'}
        </button>
        <button type="button" disabled={working} onClick={() => void reload()} style={{ background: 'transparent', border: '1px solid #ffffff2a', color: COLORS.muted, borderRadius: 6, padding: '4px 8px', fontSize: 11, cursor: 'pointer' }}>
          刷新
        </button>
        <span style={{ fontSize: 11, color: COLORS.muted }}>
          目标：已确认场景全覆盖 · 端到端 ≥70% · 加单测 ≥85%；用例 {summary.cases} 条（可运行 {summary.runnableCases} 条）
        </span>
      </div>
      {note && <div style={{ fontSize: 11, color: COLORS.muted, marginTop: 6 }}>{note}</div>}

      {/* 两个页签：场景（业务链路）与用例（单测/端到端一张卡一条，卡上第一行是目的）。 */}
      <div style={{ display: 'flex', gap: 4, marginTop: 10, flexWrap: 'wrap' }}>
        {(['scenarios', 'cases'] as const).map((id) => (
          <button key={id} type="button" onClick={() => setTab(id)} style={{ background: tab === id ? '#ffffff14' : 'transparent', border: `1px solid ${tab === id ? COLORS.accent + '88' : 'transparent'}`, color: tab === id ? COLORS.color : COLORS.muted, borderRadius: 6, padding: '2px 10px', fontSize: 11, cursor: 'pointer' }}>
            {id === 'scenarios' ? `场景（${stats.total}）` : `单测与用例（${cases.e2e + cases.unit}）`}
          </button>
        ))}
      </div>

      {tab === 'cases' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
          {cases.e2e + cases.unit === 0 ? (
            <div style={{ fontSize: 12, color: COLORS.muted, lineHeight: 1.7 }}>
              还没有登记用例。探测新增的用例会自动进清单（状态「待整合」）；治理这一步要逐条给它们写清**目的**，
              再决定保留还是淘汰——**说不清目的的用例就是维护负担**。
            </div>
          ) : (
            [...cases.managed, ...(state.cases ?? []).filter((item) => item.status === 'dropped')].map((item) => (
              <CaseCard key={item.id} item={item} {...(item.scenarioId && state.scenarios.find((entry) => entry.id === item.scenarioId) ? { scenarioName: state.scenarios.find((entry) => entry.id === item.scenarioId)!.name } : {})} />
            ))
          )}
        </div>
      ) : (
        <>
      {section(`场景流程（${stats.total}）`)}
      {stats.total === 0 ? (
        <div style={{ fontSize: 12, color: COLORS.muted, lineHeight: 1.7 }}>
          还没有场景。点「开始治理」让主对话把这份仓库的业务链路拆成一条条端到端场景——**它会先只交候选，逐条问你"要不要"**，
          你确认过的才会进覆盖清单。
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {state.scenarios.map((scenario) => (
            <ScenarioFlow
              key={scenario.id}
              scenario={scenario}
              gap={scenario.status === 'confirmed' && !(scenario.coveredBy?.length ?? 0)}
              actions={
                scenario.status === 'proposed' ? (
                  <span style={{ display: 'flex', gap: 6 }}>
                    <button type="button" disabled={working} onClick={() => void decide(scenario.id, 'confirmed')} style={{ background: COLORS.accent, color: '#0b0f14', border: 0, borderRadius: 6, padding: '2px 8px', fontSize: 10, cursor: 'pointer' }}>
                      这条要做
                    </button>
                    <button type="button" disabled={working} onClick={() => void decide(scenario.id, 'rejected')} style={{ background: 'transparent', border: '1px solid #ffffff2a', color: COLORS.muted, borderRadius: 6, padding: '2px 8px', fontSize: 10, cursor: 'pointer' }}>
                      不需要
                    </button>
                  </span>
                ) : undefined
              }
            />
          ))}
        </div>
      )}
      {stats.gaps.length > 0 && (
        <div style={{ fontSize: 11, color: COLORS.warn, marginTop: 8 }}>
          缺口 {stats.gaps.length} 个：{stats.gaps.map((item) => item.name).join('、')}——点「开始治理」让主对话逐条补上（每条都要有能跑的端到端用例）。
        </div>
      )}
        </>
      )}
    </>
  );
}
