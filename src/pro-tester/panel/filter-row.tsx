/**
 * 筛选行：**一行一组**——轴名 + 每个取值带计数，点一下只看这一组，再点一次（或点「全部」）回到全部。
 *
 * 抽出来是因为「发现」页有两根轴（类别 / 方向），两行长得一模一样；而且轴名必须写在行首
 * （真反馈："筛选项和结果的 tag 不匹配"——不写轴名，人会以为两行是同一件事）。
 */
import { COLORS } from './theme.js';

export interface FilterEntry {
  /** 这一项筛的值（原始值，例如 `kind` 的 `duplication`）。 */
  value: string;
  /** 显示出来的名字（例如「重复代码」——与卡片上的 chip 同一套词）。 */
  label: string;
  count: number;
}

export function FilterRow({
  axis,
  entries,
  active,
  total,
  onPick,
  showAll = false,
}: {
  /** 轴名：这一行按什么筛（「按类别」/「按方向」）。 */
  axis: string;
  entries: FilterEntry[];
  /** 当前选中的值（`null` = 全部）。 */
  active: string | null;
  /** 「全部」那一项上的总数。 */
  total: number;
  onPick: (value: string | null) => void;
  /** 是否在本行也放一个「全部」（两根轴时只在第一行放，免得重复）。 */
  showAll?: boolean;
}) {
  const pill = (key: string, label: string, count: number, selected: boolean, onClick: () => void) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      style={{
        background: selected ? `${COLORS.accent}22` : 'transparent',
        border: `1px solid ${selected ? COLORS.accent : '#ffffff33'}`,
        color: selected ? COLORS.accent : COLORS.muted,
        borderRadius: 999,
        padding: '1px 8px',
        fontSize: 11,
        cursor: 'pointer',
      }}
    >
      {label} {count}
    </button>
  );

  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 4, alignItems: 'center' }}>
      <span style={{ fontSize: 11, color: COLORS.muted, minWidth: 68 }}>{axis}</span>
      {showAll && pill('__all__', '全部', total, active === null, () => onPick(null))}
      {entries.map((entry) => pill(entry.value, entry.label, entry.count, active === entry.value, () => onPick(active === entry.value ? null : entry.value)))}
    </div>
  );
}
