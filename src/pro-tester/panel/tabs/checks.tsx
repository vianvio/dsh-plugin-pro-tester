/**
 * 「待检查」页签：**所有问题的行动清单**。
 *
 * * 两个动作：**开始修复**（把清单作为一条消息投进会话）与**校验完成情况**
 *   （按当时的证据重新跑一遍，只回答每条还在不在——不产生新问题）；
 * * 每一条可以从清单里手动删除（只影响清单，不删发现与证据；删错了还能恢复）；
 * * 顺序与报告一致（阻塞 → 已验证 → 更早发现），第一条就是最该先修的。
 */
import { checklistOf, checklistStats, checkStatusLabel } from '../../domain/checklist.js';
import { severityLabel } from '../../domain/finding.js';
import { chip, section } from '../parts.js';
import { COLORS, severityColor } from '../theme.js';
import type { CheckStatus } from '../../domain/types.js';
import type { Run } from '../types.js';

export interface ChecksTabProps {
  run: Run;
  /** 当前会话 id：投递清单要用它。 */
  sessionId?: string;
  busy: boolean;
  act: (endpoint: string, payload?: unknown) => Promise<void>;
}

const statusColor = (status: CheckStatus | 'open'): string =>
  status === 'fixed' ? COLORS.ok : status === 'unfixed' ? COLORS.bad : status === 'unclear' ? COLORS.warn : COLORS.muted;

export function ChecksTab({ run, sessionId, busy, act }: ChecksTabProps) {
  const items = checklistOf(run);
  const stats = checklistStats(run);
  const openIds = items.filter((item) => item.status === 'open').map((item) => item.finding.id);

  /** 三个按钮：两个主要动作是**实色**（主/次），恢复是弱化的一档。 */
  const action = (label: string, onClick: () => void, variant: 'primary' | 'secondary' | 'ghost' = 'secondary', disabled = busy) => (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={{
        background: variant === 'primary' ? COLORS.accent : variant === 'secondary' ? COLORS.neutral : 'transparent',
        border: variant === 'ghost' ? `1px solid #ffffff33` : 0,
        color: variant === 'primary' ? '#0b1220' : variant === 'secondary' ? COLORS.color : COLORS.muted,
        borderRadius: 6,
        padding: '4px 10px',
        fontSize: 11,
        fontWeight: variant === 'primary' ? 600 : 400,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {label}
    </button>
  );

  return (
    <>
      {section(
        `待检查项（${items.length}）`,
        <span style={{ fontSize: 11, color: COLORS.muted }}>
          待检查 {stats.open} · 已修复 {stats.fixed} · 仍未修复 {stats.unfixed} · 说不清 {stats.unclear}
          {stats.dismissed ? ` · 已移除 ${stats.dismissed}` : ''}
        </span>,
      )}

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
        {action('开始修复', () => void act('pro-tester/fix', { sessionId }), 'primary', busy || stats.open + stats.unfixed === 0)}
        {action('校验完成情况', () => void act('pro-tester/verify', { ids: openIds }), 'secondary', busy || openIds.length === 0)}
        {stats.dismissed > 0 && action(`恢复已移除（${stats.dismissed}）`, () => void act('pro-tester/dismiss', { ids: run.checklist?.dismissed ?? [], undo: true }), 'ghost')}
      </div>
      <div style={{ fontSize: 11, color: COLORS.muted, marginBottom: 8 }}>
        「开始修复」把清单投进当前会话；「校验完成情况」按当时的证据重新跑，只回答每条还在不在——不产生新问题。
      </div>

      {items.length === 0 && <div style={{ color: COLORS.muted, fontSize: 12 }}>没有待检查项：还没有发现，或全部被你移除了（可以点「恢复已移除」）。</div>}
      {items.map((item) => {
        const finding = item.finding;
        return (
          <div key={finding.id} style={{ border: `1px solid ${item.status === 'fixed' ? COLORS.ok + '55' : '#ffffff1a'}`, borderRadius: 8, padding: 8, marginBottom: 6, background: '#ffffff08' }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
              <span style={{ fontWeight: 600, fontSize: 12, flex: 1 }}>{finding.title}</span>
              {chip(checkStatusLabel(item.status), statusColor(item.status))}
              <button type="button" onClick={() => void act('pro-tester/dismiss', { ids: [finding.id] })} title="从清单里移除（不删发现与证据）" style={{ background: 'transparent', border: 0, color: COLORS.muted, cursor: 'pointer', fontSize: 11, padding: 0 }}>
                移除
              </button>
            </div>
            <div style={{ marginTop: 4 }}>
              {chip(severityLabel(finding.severity), severityColor(finding.severity))}
              {chip(finding.kind, COLORS.accent)}
              {finding.where && <code style={{ fontSize: 11, color: COLORS.muted }}>{finding.where}</code>}
            </div>
            {finding.cause && <div style={{ fontSize: 11, color: COLORS.muted, marginTop: 4 }}>根因：{finding.cause}</div>}
            {item.result?.note && <div style={{ fontSize: 11, marginTop: 4 }}>复核说明：{item.result.note}</div>}
          </div>
        );
      })}
    </>
  );
}
