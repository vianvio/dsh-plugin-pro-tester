/**
 * 「按提交记录」那一栏：仓库 → 未提交改动 / 分支 / 历史提交，多选。
 *
 * 多个仓库**分开列**（各自一棵小树），因为"同一改动横跨两个仓库"时，人要先看清它属于哪一个——
 * 这也是报告里"这条发现属于哪次改动"的凭据来源。
 *
 * **历史提交默认只展开 5 条**（其余收在「展开全部（还有 N 条）」后面）：一个仓库动辄几十条提交，
 * 全铺开会把下方的「开始执行」顶到看不见的地方——而那个按钮才是这一栏的目的。展开/收起按仓库各记各的。
 */
import { useState, type ReactNode } from 'react';
import { card, secondaryButton } from './parts.js';
import { COLORS } from './theme.js';
import { selectionKey, type RepoScan, type Selection } from './types.js';

/** 历史提交默认展开几条：再多就把「开始执行」挤出屏幕（见文件头）。 */
export const COMMITS_SHOWN = 5;

/**
 * 历史提交这一组**可见**的那几条（收起的判据只有这一份）。
 *
 * 抽出来是为了能被直接测：面板的渲染测试是静态标记（不跑点击），展开/收起是同一个组件的状态翻转——
 * 判据留在这里，"默认 5 条、展开后全部"就不会各写一份。
 */
export function visibleCommits<T>(commits: readonly T[], expanded: boolean): readonly T[] {
  return expanded ? commits : commits.slice(0, COMMITS_SHOWN);
}

export interface RepoPickerProps {
  repos: RepoScan[] | null;
  reposError: string;
  /** 宿主给的诊断（空结果时才有）：看的是哪个目录、为什么这里是空的、下一步怎么办。 */
  reposNote?: string;
  loadingRepos: boolean;
  onLoadRepos: () => void;
  selections: Selection[];
  onToggle: (selection: Selection) => void;
  onSelectNone: () => void;
}

/** 一行勾选：标签 + 一行副标题（数字与状态都写在这里）。 */
const row = (key: string, label: string, sub: string, checked: boolean, onToggleRow: () => void) => (
  <label key={key} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', padding: '3px 0', cursor: 'pointer' }}>
    <input type="checkbox" checked={checked} onChange={onToggleRow} style={{ marginTop: 3 }} />
    <span style={{ fontSize: 12, lineHeight: 1.5 }}>
      {label}
      <span style={{ color: COLORS.muted, fontSize: 11 }}> {sub}</span>
    </span>
  </label>
);

const group = (title: string, children: ReactNode) => (
  <div style={{ marginTop: 6 }}>
    <div style={{ fontSize: 11, color: COLORS.muted, letterSpacing: 0.3 }}>{title}</div>
    {children}
  </div>
);

export function RepoPicker(props: RepoPickerProps) {
  const { repos, reposError, reposNote, loadingRepos, onLoadRepos, selections, onToggle, onSelectNone } = props;
  const selected = new Set(selections.map(selectionKey));
  /** 哪些仓库的历史提交被展开了（按仓库记：多仓库时不该一起动）。 */
  const [expanded, setExpanded] = useState<string[]>([]);
  const toggleExpanded = (root: string) => setExpanded((current) => (current.includes(root) ? current.filter((item) => item !== root) : [...current, root]));

  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', marginTop: 8, paddingRight: 2 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ color: COLORS.muted, fontSize: 11 }}>
          {loadingRepos ? '正在读提交记录…' : repos ? `${repos.length} 个仓库${repos.some((repo) => repo.uncommitted) ? '，有未提交改动' : ''}` : '还没读'}
        </span>
        <span style={{ flex: 1 }} />
        {selections.length > 0 && (
          <button type="button" onClick={onSelectNone} style={{ background: 'transparent', border: 0, color: COLORS.accent, fontSize: 11, cursor: 'pointer', padding: 0 }}>
            清空选择（{selections.length}）
          </button>
        )}
        <button type="button" onClick={onLoadRepos} style={secondaryButton}>
          重新读
        </button>
      </div>
      {reposError && <div style={{ marginTop: 6, color: COLORS.bad, fontSize: 11 }}>{reposError}</div>}
      {/* 空结果必须给出**宿主那句诊断**（看的是哪个目录、为什么空）：只说"没找到仓库"会把"看错目录"说成"这里没有"。 */}
      {repos?.length === 0 && (
        <div style={{ marginTop: 8, color: COLORS.muted, fontSize: 11, lineHeight: 1.6 }}>
          {reposNote || '这个工作区里没找到 git 仓库。可以改用「按描述」。'}
        </div>
      )}
      {repos?.map((repo) => (
        <div key={repo.root} style={card}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <strong style={{ fontSize: 12 }}>{repo.name}</strong>
            <span style={{ color: COLORS.muted, fontSize: 11 }}>{repo.branch ? `当前 ${repo.branch}` : 'detached HEAD'}</span>
          </div>
          {repo.error && <div style={{ color: COLORS.warn, fontSize: 11, marginTop: 4 }}>{repo.error}</div>}

          {group(
            '未提交改动',
            repo.uncommitted
              ? row(
                  `${repo.root}-uncommitted`,
                  `未提交的 ${repo.uncommitted.files} 个文件`,
                  `已暂存 ${repo.uncommitted.staged} · 未暂存 ${repo.uncommitted.unstaged} · 未跟踪 ${repo.uncommitted.untracked}${repo.uncommitted.sample.length ? ` · ${repo.uncommitted.sample.slice(0, 3).join(', ')}` : ''}`,
                  selected.has(selectionKey({ repo: repo.root, kind: 'uncommitted' })),
                  () => onToggle({ repo: repo.root, kind: 'uncommitted' }),
                )
              : <div style={{ fontSize: 11, color: COLORS.muted }}>工作区是干净的</div>,
          )}

          {repo.branches.length > 0 &&
            group(
              '分支',
              repo.branches.slice(0, 12).map((branch) =>
                row(
                  `${repo.root}-branch-${branch.name}`,
                  branch.name,
                  `${branch.current ? '（当前）' : ''}${branch.head} · ${branch.subject.slice(0, 40)} · ${branch.date}`,
                  selected.has(selectionKey({ repo: repo.root, kind: 'branch', ref: branch.name })),
                  () => onToggle({ repo: repo.root, kind: 'branch', ref: branch.name }),
                ),
              ),
            )}

          {repo.commits.length > 0 &&
            (() => {
              const open = expanded.includes(repo.root);
              const shown = visibleCommits(repo.commits, open);
              const rest = repo.commits.length - shown.length;
              return group('历史提交', [
                ...shown.map((commit) =>
                  row(
                    `${repo.root}-commit-${commit.sha}`,
                    `${commit.short} ${commit.subject.slice(0, 50)}`,
                    `${commit.author} · ${commit.date}${commit.refs ? ` · ${commit.refs}` : ''}`,
                    selected.has(selectionKey({ repo: repo.root, kind: 'commit', ref: commit.sha })),
                    () => onToggle({ repo: repo.root, kind: 'commit', ref: commit.sha }),
                  ),
                ),
                // 操作口**就放在被收起的那一段的位置**（列表末尾）：看得见"下面还有"，点开就在原地展开。
                repo.commits.length > COMMITS_SHOWN ? (
                  <button
                    key={`${repo.root}-commits-toggle`}
                    type="button"
                    onClick={() => toggleExpanded(repo.root)}
                    style={{ background: 'transparent', border: 0, color: COLORS.accent, fontSize: 11, cursor: 'pointer', padding: '3px 0' }}
                  >
                    {open ? '收起' : `展开全部（还有 ${rest} 条）`}
                  </button>
                ) : null,
              ]);
            })()}
        </div>
      ))}
    </div>
  );
}
