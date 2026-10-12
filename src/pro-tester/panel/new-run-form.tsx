/**
 * 新建一次测试：**两种入口**，界面上一眼分得开。
 *
 * * **按提交记录**（默认）：仓库 → 未提交改动 / 分支 / 提交，多选。选中的东西会被宿主**展开**
 *   成"哪些提交、哪些文件"，探针拿到的就是这个范围——这就是"测试要有来源"。
 * * **按描述**：一句话描述；**留空 = 模型自行判断范围**（界面上把这件事说出来，而不是让它看起来
 *   像忘了填）。
 *
 * 为什么默认第一条：一上来就问"测什么"是在要求用户替模型做范围判断，而提交记录已经把范围写在
 * 那里了——未提交的改动、刚提的那几次、还没合的分支，这些就是最该测的东西。
 */
import { COLORS } from './theme.js';
import { DirectionPicker } from './direction-picker.js';
import { RepoPicker } from './repo-picker.js';
import type { RepoScan, Selection } from './types.js';

export interface NewRunFormProps {
  mode: 'git' | 'describe';
  onMode: (mode: 'git' | 'describe') => void;
  description: string;
  onDescription: (value: string) => void;
  /** 这次要跑的分析方向（默认全选）。 */
  directions: string[];
  onToggleDirection: (id: string) => void;
  repos: RepoScan[] | null;
  reposError: string;
  /** 宿主对"为什么一个仓库都没有"的诊断（可选：静态渲染时没有它）。 */
  reposNote?: string;
  loadingRepos: boolean;
  onLoadRepos: () => void;
  selections: Selection[];
  onToggle: (selection: Selection) => void;
  onSelectNone: () => void;
  busy: boolean;
  onCreate: () => Promise<void>;
}

export function NewRunForm(props: NewRunFormProps) {
  const { mode, onMode, description, onDescription, directions, onToggleDirection, selections, onSelectNone, onCreate, busy } = props;
  const modeTab = (id: 'git' | 'describe', label: string, hint: string) => (
    <button
      key={id}
      type="button"
      title={hint}
      onClick={() => onMode(id)}
      style={{
        background: mode === id ? '#ffffff14' : 'transparent',
        border: `1px solid ${mode === id ? COLORS.accent + '99' : '#ffffff22'}`,
        color: mode === id ? COLORS.color : COLORS.muted,
        borderRadius: 6,
        padding: '4px 10px',
        fontSize: 12,
        cursor: 'pointer',
        fontWeight: mode === id ? 600 : 400,
      }}
    >
      {label}
    </button>
  );

  const canCreate = (mode === 'describe' ? true : selections.length > 0) && directions.length > 0;

  return (
    <div style={{ marginTop: 14, fontSize: 12, lineHeight: 1.7, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <p style={{ margin: '0 0 8px', color: COLORS.muted }}>
        还没有测试。选一种入口，点「新建并开跑」——宿主<strong>立刻</strong>按选中的方向并行派探针（先侦察，再跑），每条发现都要有跑过的证据。
      </p>
      <div style={{ display: 'flex', gap: 6 }}>
        {modeTab('git', '按提交记录', '从未提交的改动开始，列出仓库/分支/提交让你多选')}
        {modeTab('describe', '按描述', '一句话说测什么；留空就是让模型自行判断范围')}
      </div>

      <DirectionPicker selected={directions} onToggle={onToggleDirection} disabled={busy} />

      {mode === 'git' ? (
        <RepoPicker {...props} />
      ) : (
        <div style={{ marginTop: 8 }}>
          <input
            aria-label="这次测什么"
            placeholder="这次测什么（例：换模型的上下文交接）；留空 = 模型自行判断"
            value={description}
            onChange={(event) => onDescription(event.target.value)}
            style={{ width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 6, border: `1px solid #ffffff33`, background: '#00000040', color: COLORS.color, fontSize: 12 }}
          />
          {!description.trim() && (
            <div style={{ marginTop: 6, fontSize: 11, color: COLORS.muted }}>
              没填描述 = <strong>模型自行判断范围</strong>：它会先说明自己看了哪些地方、为什么，再动手。
            </div>
          )}
        </div>
      )}

      <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
        <button
          type="button"
          disabled={busy || !canCreate}
          onClick={() => void onCreate()}
          style={{ background: COLORS.accent, border: 0, color: '#0b1220', borderRadius: 6, padding: '5px 12px', fontSize: 12, cursor: canCreate ? 'pointer' : 'default', fontWeight: 600, opacity: busy || !canCreate ? 0.5 : 1 }}
        >
          新建并开跑
        </button>
        <span style={{ fontSize: 11, color: COLORS.muted }}>
          {busy
            ? '正在按这些方向派探针…'
            : mode === 'git'
              ? selections.length
                ? `已选 ${selections.length} 项：会展开成具体提交与改动文件，探针按它跑`
                : '先勾一项（未提交改动 / 分支 / 提交）'
              : '也可以直接让模型开：tester_run'}
        </span>
      </div>
    </div>
  );
}
