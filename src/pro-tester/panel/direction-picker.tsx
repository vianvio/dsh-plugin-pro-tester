/**
 * 分析方向多选：**只在新建表单里用**——支持一键切换「代码探测 / 测试套件治理 / 全部方向」预设，
 * 并可按组自由勾选微调。方向清单与预设来自 `domain/strategy.ts`。
 */
import { STRATEGY_GROUPS, STRATEGY_GROUP_META, STRATEGY_META_LIST, STRATEGY_PRESETS } from '../domain/strategy.js';

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && right.every((id) => left.includes(id));

export function DirectionPicker({
  selected,
  onToggle,
  onSelectPreset,
  disabled,
}: {
  selected: string[];
  onToggle: (id: string) => void;
  onSelectPreset?: (ids: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <div>
      {onSelectPreset && (
        <div className="pt-preset-bar" role="group" aria-label="方向预设">
          {(['probe', 'governance', 'all'] as const).map((key) => {
            const preset = STRATEGY_PRESETS[key];
            const active = sameSet(selected, preset.strategies);
            return (
              <button
                key={key}
                type="button"
                className="pt-filter-pill"
                aria-pressed={active}
                disabled={disabled}
                onClick={() => onSelectPreset([...preset.strategies])}
              >
                {preset.label}（{preset.strategies.length}）
              </button>
            );
          })}
        </div>
      )}
      <p className="pt-direction-intro">这次要执行哪些方向（可点上方预设快速切换，未勾选的方向会在报告中标记为「未执行」）</p>
      <div className="pt-direction-picker-grid">
        {STRATEGY_GROUPS.map((group) => {
          const strategies = STRATEGY_META_LIST.filter((strategy) => strategy.group === group);
          return (
            <div key={group} className="pt-direction-group">
              <div className="pt-direction-group-title" title={STRATEGY_GROUP_META[group].question}>
                <span>{STRATEGY_GROUP_META[group].label}</span>
                <span>
                  {strategies.filter((strategy) => selected.includes(strategy.id)).length} / {strategies.length}
                </span>
              </div>
              <div className="pt-direction-options">
                {strategies.map((strategy) => (
                  <label key={strategy.id} className="pt-direction-option" data-checked={selected.includes(strategy.id)} title={strategy.whenToUse}>
                    <input type="checkbox" checked={selected.includes(strategy.id)} disabled={disabled} onChange={() => onToggle(strategy.id)} />
                    {strategy.label}
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
