/**
 * 分析方向多选：**只在新建表单里用**——决定这次跑哪些方向（默认全选；不收窄就是全跑）。
 *
 * 它**不再**用在 run 视图里：那里的方向是"状态 + 补跑动作"（见 `direction-bar.tsx`）。
 * 一个控件两套语义（"这次跑哪些" vs "重跑哪些"）过时且容易误会——真反馈："这部分交互应该过时了"。
 *
 * 方向清单来自 `domain/strategy.ts` 的 `STRATEGY_META`——与工具 `tester_strategies`、报告汇总读的是同一份源
 * （正文在 `method/`，那是探针读的；面板只要元数据，别把七份方法论拖进客户端包）。
 */
import { COLORS } from './theme.js';
import { STRATEGY_GROUPS, STRATEGY_GROUP_META, STRATEGY_META_LIST } from '../domain/strategy.js';

export function DirectionPicker({
  selected,
  onToggle,
  disabled,
}: {
  selected: string[];
  onToggle: (id: string) => void;
  disabled?: boolean;
}) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 11, color: COLORS.muted, marginBottom: 4 }}>这次要执行哪些方向（默认全选；勾掉的这次不执行，报告里会标成「未执行」）</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {STRATEGY_GROUPS.map((group) => (
          <div key={group} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' }}>
            <span title={STRATEGY_GROUP_META[group].question} style={{ fontSize: 10, color: COLORS.muted, minWidth: 64 }}>
              {STRATEGY_GROUP_META[group].label}
            </span>
            {STRATEGY_META_LIST.filter((strategy) => strategy.group === group)
              .map((strategy) => {
          const checked = selected.includes(strategy.id);
          return (
            <label
              key={strategy.id}
              title={strategy.whenToUse}
              style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: checked ? COLORS.color : COLORS.muted, cursor: disabled ? 'default' : 'pointer' }}
            >
              <input type="checkbox" checked={checked} disabled={disabled} onChange={() => onToggle(strategy.id)} style={{ margin: 0 }} />
              {strategy.label}
            </label>
          );
              })}
          </div>
        ))}
      </div>
    </div>
  );
}
