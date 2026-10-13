/**
 * 「单测」页签：**每条用例一张卡，卡上第一行就是它干什么用**（用户拍的要求）。
 *
 * 为什么目的要写在一级位置：反复探测会让用例越堆越多，而"这条是干什么的"一旦说不清，它就既不敢删
 * （不知道删了会怎样）也没人看（读一遍不知道在保什么）——**目的说不清的用例就是维护负担**。
 * 所以卡片按「目的 → 覆盖哪条场景 → 落点/跑法 → 状态」排，判据全部来自 `domain/governance.ts`。
 */
import { caseCommandOf, type CaseItem } from '../domain/governance-cases.js';
import { COLORS } from './theme.js';

/** 状态 chip：待整合（new，warn）/ 已保留（kept，ok）/ 已淘汰（dropped，muted）。 */
const STATUS = {
  new: { label: '待整合', color: COLORS.warn },
  kept: { label: '已保留', color: COLORS.ok },
  dropped: { label: '已淘汰', color: COLORS.muted },
} as const;

export interface CaseCardProps {
  item: CaseItem;
  /** 它覆盖的场景名（宿主按 id 查好再传进来；查不到就显示"没挂场景"）。 */
  scenarioName?: string;
}

export function CaseCard({ item, scenarioName }: CaseCardProps) {
  const status = STATUS[item.status];
  return (
    <div style={{ border: `1px solid ${item.status === 'dropped' ? '#ffffff14' : '#ffffff1a'}`, borderRadius: 8, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4, opacity: item.status === 'dropped' ? 0.6 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: COLORS.color, fontWeight: 600 }}>{item.purpose}</span>
        <span style={{ fontSize: 10, color: status.color, border: `1px solid ${status.color}55`, borderRadius: 4, padding: '0 4px' }}>{status.label}</span>
        <span style={{ fontSize: 10, color: COLORS.muted }}>{item.kind === 'e2e' ? '端到端' : '单测'}</span>
      </div>
      <div style={{ fontSize: 11, color: COLORS.muted }}>
        覆盖：{scenarioName ?? '没挂场景（单测可以独立存在，但要能说清它在保什么）'}
      </div>
      <div style={{ fontSize: 11, color: COLORS.muted }}>
        落点：<code>{item.target ?? '（默认治理目录）'}</code> · 跑法：<code>{item.command ?? caseCommandOf(item)}</code>
      </div>
      {item.note && <div style={{ fontSize: 11, color: COLORS.muted }}>备注：{item.note}</div>}
    </div>
  );
}
