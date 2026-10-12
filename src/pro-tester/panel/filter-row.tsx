/**
 * 筛选行：**一行一组**——轴名 + 每个取值带计数，点一下只看这一组，再点一次（或点这行自己的「全部」）
 * 回到这一根轴不筛。
 *
 * 抽出来是因为「发现」页有四根轴（状态 / 证据 / 类别 / 方向），四行长得一模一样；而且轴名必须写在行首
 * （真反馈："筛选项和结果的 tag 不匹配"——不写轴名，人会以为几行是同一件事）。
 *
 * 取值是**泛型**：每根轴有自己的取值类型（状态的 `StateValue`、类别的 `FindingKind`…），
 * 这样 `active` / `onPick` 跟着取值走，调用点不用 `as` 回回都转一次。
 */
import { COLORS } from './theme.js';

export interface FilterEntry<V extends string = string> {
  /** 这一项筛的值（原始值，例如 `kind` 的 `duplication`）。 */
  value: V;
  /** 显示出来的名字（例如「重复代码」——与卡片上的 chip 同一套词）。 */
  label: string;
  count: number;
}

export function FilterRow<V extends string>({
  axis,
  entries,
  active,
  total,
  onPick,
  showAll = false,
}: {
  /** 轴名：这一行按什么筛（「按状态」/「按证据」/「按类别」/「按方向」）。 */
  axis: string;
  entries: FilterEntry<V>[];
  /** 当前选中的值（`null` = 这一根轴不筛）。 */
  active: V | null;
  /** 「全部」那一项上的数（= 这一根轴放掉之后还剩几条）。 */
  total: number;
  onPick: (value: V | null) => void;
  /**
   * 是否在本行也放一个「全部」。
   *
   * 四根轴时**每行都放**：只有第一行那颗「全部」清不掉别的轴，人点了没反应就会以为筛选坏了。
   * 状态那一行不放（它"不筛"的那一支是「清单」，本身就是行里的一颗标签，见 `finding-filters.ts`）。
   */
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
