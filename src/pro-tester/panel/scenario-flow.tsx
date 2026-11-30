/**
 * **场景流程展示**：一条业务链路画成横向步骤流，状态与真实覆盖来自单一判据（`domain/governance.ts`）。
 */
import type { ReactNode } from 'react';
import { SCENARIO_STATUS_LABEL, type Scenario } from '../domain/governance.js';
import { COLORS, tint } from './theme.js';

const STATUS_COLOR: Record<Scenario['status'], string> = {
  proposed: COLORS.warn,
  confirmed: COLORS.accent,
  rejected: COLORS.muted,
};

export interface ScenarioFlowProps {
  scenario: Scenario;
  /** 已确认但没覆盖 = 缺口：卡片整体用 warn 描边。 */
  gap?: boolean;
  /** 覆盖它的正式用例引用（由 `scenarioCoverRefs` 计算；不传则兼容读 `scenario.coveredBy`）。 */
  coveredRefs?: readonly string[];
  /** 右侧的动作（确认 / 不要）；没给就只展示。 */
  actions?: ReactNode;
}

export function ScenarioFlow({ scenario, gap, coveredRefs, actions }: ScenarioFlowProps) {
  const statusColor = STATUS_COLOR[scenario.status];
  const covers = coveredRefs ?? scenario.coveredBy ?? [];
  return (
    <div
      style={{
        border: `1px solid ${gap ? tint(COLORS.warn, 47) : COLORS.border}`,
        borderRadius: 10,
        background: COLORS.surface,
        overflowWrap: 'anywhere',
        padding: 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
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
                  background: COLORS.hover,
                  border: `1px solid ${COLORS.border}`,
                  borderRadius: 5,
                  padding: '3px 8px',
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
        {covers.length ? `覆盖：${covers.join(' · ')}` : gap ? '缺口：已确认但还没有端到端用例' : '还没有覆盖'}
        {scenario.note ? ` ｜ ${scenario.note}` : ''}
      </div>
    </div>
  );
}
