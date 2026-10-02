/**
 * 分析方向多选：**默认全选**。
 *
 * 两处用它：
 * * 新建测试时——决定这次跑哪些方向（不收窄就是全部）；
 * * run 视图里——显示每个方向已跑/未跑，并用来补派没跑的方向（默认只勾未跑的）。
 *
 * 方向清单来自 `method/strategies.ts`——与工具 `tester_strategies` 读的是同一份源。
 */
import { COLORS } from './theme.js';
import { STRATEGY_TEXT_LIST } from '../method/strategies.js';

export function DirectionPicker({
  selected,
  onToggle,
  covered,
  disabled,
}: {
  selected: string[];
  onToggle: (id: string) => void;
  /** 已跑的方向（run 视图传；新建时不传——那时还没有"已跑"）。 */
  covered?: Record<string, boolean>;
  disabled?: boolean;
}) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 11, color: COLORS.muted, marginBottom: 4 }}>分析方向（默认全选；不收窄就是全跑）</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {STRATEGY_TEXT_LIST.map((strategy) => {
          const checked = selected.includes(strategy.id);
          return (
            <label
              key={strategy.id}
              title={strategy.whenToUse}
              style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: checked ? COLORS.color : COLORS.muted, cursor: disabled ? 'default' : 'pointer' }}
            >
              <input type="checkbox" checked={checked} disabled={disabled} onChange={() => onToggle(strategy.id)} style={{ margin: 0 }} />
              {strategy.label}
              {covered ? <span style={{ color: covered[strategy.id] ? COLORS.ok : COLORS.warn }}>{covered[strategy.id] ? '已跑' : '未跑'}</span> : null}
            </label>
          );
        })}
      </div>
    </div>
  );
}
