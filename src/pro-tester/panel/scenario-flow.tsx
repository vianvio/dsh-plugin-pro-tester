/**
 * **场景流程展示**（第一版）：一条业务链路画成"步骤流"，右边挂状态与覆盖。
 *
 * 设计取舍（用户说"先做一版你觉得最合适的"）：
 *
 * * **横向步骤流**：业务链路的本质是**顺序**，所以步骤横向排、步骤之间用 `→` 连（窄了就自动换行，
 *   用 flex-wrap 而不是横向滚动条——治理页是拿来"一眼看明白"的，不是拿来拖的）；
 * * **状态与覆盖放在标题行与底行**，不塞进步骤里：步骤回答"这条链路怎么走"，状态回答"要不要做"、
 *   覆盖回答"做没做"，三件事混在一行会都看不清；
 * * **缺口要显眼**：已确认但没有覆盖的场景，边框与底行都用 warn 色——治理就是冲着这些去的；
 * * 步骤为空时不画空框，直接说"没写步骤"（缺字段是常态，不该让卡片塌成一条线）。
 */
import type { ReactNode } from 'react';
import { SCENARIO_STATUS_LABEL, type Scenario } from '../domain/governance.js';
import { COLORS } from './theme.js';

/** 状态 → 颜色：待确认（warn）/ 已确认（accent）/ 不需要（muted）。 */
const STATUS_COLOR: Record<Scenario['status'], string> = {
  proposed: COLORS.warn,
  confirmed: COLORS.accent,
  rejected: COLORS.muted,
};

export interface ScenarioFlowProps {
  scenario: Scenario;
  /** 已确认但没覆盖 = 缺口：卡片整体用 warn 描边。 */
  gap?: boolean;
  /** 右侧的动作（确认 / 不要 / 补覆盖）；没给就只展示。 */
  actions?: ReactNode;
}

export function ScenarioFlow({ scenario, gap, actions }: ScenarioFlowProps) {
  const statusColor = STATUS_COLOR[scenario.status];
  return (
    <div
      style={{
        border: `1px solid ${gap ? COLORS.warn : '#ffffff1a'}`,
        borderRadius: 8,
        padding: '8px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: COLORS.color, fontWeight: 600 }}>{scenario.name}</span>
        <span style={{ fontSize: 10, color: statusColor, border: `1px solid ${statusColor}55`, borderRadius: 4, padding: '0 4px' }}>
          {SCENARIO_STATUS_LABEL[scenario.status]}
        </span>
        <span style={{ flex: 1 }} />
        {actions}
      </div>

      {scenario.steps.length ? (
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
          {scenario.steps.map((step, index) => (
            <span key={`${scenario.id}-step-${index}`} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {index > 0 && <span style={{ fontSize: 10, color: COLORS.muted }}>→</span>}
              <span
                style={{
                  fontSize: 11,
                  color: COLORS.color,
                  background: '#ffffff0d',
                  border: '1px solid #ffffff14',
                  borderRadius: 999,
                  padding: '1px 8px',
                }}
              >
                {step}
              </span>
            </span>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 11, color: COLORS.muted }}>（没写步骤：这条链路怎么走还不清楚）</div>
      )}

      {scenario.expected && <div style={{ fontSize: 11, color: COLORS.muted }}>验收点：{scenario.expected}</div>}

      <div style={{ fontSize: 11, color: gap ? COLORS.warn : COLORS.muted }}>
        {scenario.coveredBy?.length ? `覆盖：${scenario.coveredBy.join(' · ')}` : gap ? '缺口：已确认但还没有端到端用例' : '还没有覆盖'}
        {scenario.note ? ` ｜ ${scenario.note}` : ''}
      </div>
    </div>
  );
}
