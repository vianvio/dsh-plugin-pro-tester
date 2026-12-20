/**
 * `.pro-tester/cases/` 正式用例卡片：第一行写清目的，随后是规范标签、场景绑定、用例/断言量与跑法。
 * 同时兼容磁盘实时盘点项（`SuiteCaseInfo`）与旧 `CaseItem`。
 */
import { caseCommandOf, caseScenarioIds, type CaseItem, type SuiteCaseInfo } from '../domain/governance-cases.js';
import { COLORS } from './theme.js';

const STATUS = {
  new: { label: '待整合', color: COLORS.warn },
  kept: { label: '已保留', color: COLORS.ok },
  dropped: { label: '已淘汰', color: COLORS.muted },
} as const;

export interface CaseCardProps {
  item: CaseItem | SuiteCaseInfo;
  scenarioName?: string;
  scenarioNames?: readonly string[];
}

const isDiskCase = (item: CaseItem | SuiteCaseInfo): item is SuiteCaseInfo => 'path' in item;

export function CaseCard({ item, scenarioName, scenarioNames }: CaseCardProps) {
  const ids = caseScenarioIds(item);
  const scenarioLabel = scenarioNames?.length
    ? scenarioNames.join('、')
    : scenarioName ?? (ids.length ? ids.join('、') : '');
  if (isDiskCase(item)) {
    const badges: { label: string; color: string }[] = [
      { label: item.kind === 'e2e' ? '端到端' : '单测', color: COLORS.accent },
    ];
    if (item.missingHeader) badges.push({ label: '缺 @purpose', color: COLORS.warn });
    if (item.missingScenario) badges.push({ label: '缺 @scenario', color: COLORS.warn });
    if (item.invalidScenarios?.length) badges.push({ label: '无效 @scenario', color: COLORS.bad });
    if (item.zeroAsserts) badges.push({ label: '零断言', color: COLORS.bad });
    if (item.fragment) badges.push({ label: '碎片文件', color: COLORS.warn });
    return (
      <div style={{ border: `1px solid ${COLORS.border}`, borderRadius: 8, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, color: COLORS.color, fontWeight: 600 }}>{item.purpose}</span>
          {badges.map((badge) => (
            <span key={badge.label} style={{ fontSize: 10, color: badge.color, border: `1px solid ${badge.color}55`, borderRadius: 4, padding: '0 4px' }}>
              {badge.label}
            </span>
          ))}
        </div>
        <div style={{ fontSize: 11, color: COLORS.muted }}>
          {item.tests} 用例 · {item.asserts} 断言 · {item.lines} 行
          {scenarioLabel ? ` ｜ 场景：${scenarioLabel}` : ''}
          {item.invalidScenarios?.length ? ` ｜ 无效 @scenario：${item.invalidScenarios.join('、')}` : ''}
          {item.modules.length ? ` ｜ 覆盖模块：${item.modules.slice(0, 3).join('、')}` : ''}
        </div>
        <div style={{ fontSize: 11, color: COLORS.muted }}>
          落点：<code>{item.path}</code> · 跑法：<code>{item.command}</code>
        </div>
      </div>
    );
  }
  const status = STATUS[item.status];
  return (
    <div style={{ border: `1px solid ${COLORS.border}`, borderRadius: 8, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4, opacity: item.status === 'dropped' ? 0.6 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: COLORS.color, fontWeight: 600 }}>{item.purpose}</span>
        <span style={{ fontSize: 10, color: status.color, border: `1px solid ${status.color}55`, borderRadius: 4, padding: '0 4px' }}>{status.label}</span>
        <span style={{ fontSize: 10, color: COLORS.muted }}>{item.kind === 'e2e' ? '端到端' : '单测'}</span>
      </div>
      <div style={{ fontSize: 11, color: COLORS.muted }}>
        覆盖：{scenarioLabel || '没挂场景（单测可以独立存在，但要能说清它在保什么）'}
      </div>
      <div style={{ fontSize: 11, color: COLORS.muted }}>
        落点：<code>{item.target ?? '（默认治理目录）'}</code> · 跑法：<code>{item.command ?? caseCommandOf(item)}</code>
      </div>
      {item.note && <div style={{ fontSize: 11, color: COLORS.muted }}>备注：{item.note}</div>}
    </div>
  );
}
