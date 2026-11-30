/**
 * 「哪些勾选是合法的」：**唯一一份判据**（真发现 f_bebc7cc4）。
 *
 * 从 `git/targets.ts` 拆出来（文件预算 500 行，但哪些勾选合法是一件事）：工具（`tools/run.ts`）与面板
 * （`panel-rpc/panel-deps.ts`）从前各写一遍谓词，同一份 payload 一边被静默丢掉、一边被接受。
 * 判据只有三句：repo 要是非空字符串；kind 只能是 uncommitted / commit / branch；ref 可选、给了就 trim。
 *
 * **不合法就留下原因**：返回的 `items` 与输入一一对应，合法的给 `selection`、不合法的给 `problem`
 * （带一句人能读懂的原因）。展开时不合法的会变成带 `error` 的 ScopeTarget，而不是从列表里消失。
 */
import type { ScopeTarget, TargetKind, TargetSelection } from '../domain/types.js';

const TARGET_KINDS: readonly TargetKind[] = ['uncommitted', 'commit', 'branch'];

/** 校验单个 git 引用（提交 SHA / 分支名）：禁止以 `-` 开头（防 `--output=` 选项注入）、空白、控制字符或 `..` 范围。 */
export function isSafeGitRef(ref: string): boolean {
  return Boolean(ref) && !ref.startsWith('-') && !/[\s\x00-\x1f\x7f]/.test(ref) && !ref.includes('..');
}

/** 一条不合法的勾选：**不静默丢**，连原因一起交回调用方。 */
export interface SelectionProblem {
  index: number;
  kind: string;
  ref?: string;
  error: string;
}

/** 一条输入对应的解析结果：合法选择，或一条说得清原因的问题。 */
export type SelectionItem = { selection: TargetSelection } | { problem: SelectionProblem };

/**
 * 「哪些勾选是合法的」**唯一一份判据**（真发现 f_bebc7cc4）。
 *
 * 判据只有三句：repo 要是非空字符串；kind 只能是 uncommitted / commit / branch；ref 可选、
 * 给了就 trim。**不合法就留下原因**——工具那条路从前直接 `.filter` 掉（`entry?.repo`），
 * 面板那条路只看 `typeof repo === 'string'`，同一份 payload 一边被丢、一边被接受：
 * 一次没有范围的测试看起来完全正常，而报告里没有任何"选择被丢了"的痕迹。
 */
export function parseSelections(raw: unknown): { selections: TargetSelection[]; items: SelectionItem[] } {
  const list = Array.isArray(raw) ? raw : [];
  const selections: TargetSelection[] = [];
  const items: SelectionItem[] = [];
  list.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      items.push({ problem: { index, kind: '', error: `targets[${index}] 不是一条选择（要 {repo, kind, ref}）` } });
      return;
    }
    const record = entry as Record<string, unknown>;
    const kind = String(record.kind ?? '');
    const ref = typeof record.ref === 'string' && record.ref.trim() ? record.ref.trim() : undefined;
    const repo = typeof record.repo === 'string' ? record.repo.trim() : '';
    if (!repo) {
      items.push({ problem: { index, kind, ...(ref ? { ref } : {}), error: `targets[${index}] 没有仓库根（repo 为空）——展开不出范围，请指名一个仓库（tester_targets 返回的 root）。` } });
      return;
    }
    if (!TARGET_KINDS.includes(kind as TargetKind)) {
      items.push({ problem: { index, kind, ...(ref ? { ref } : {}), error: `targets[${index}] 的 kind 不认识：${kind || '(空)'}（只支持 uncommitted / commit / branch）。` } });
      return;
    }
    if (ref && !isSafeGitRef(ref)) {
      items.push({ problem: { index, kind, ref, error: `targets[${index}] 的 ref 不合法（禁止以 - 开头、空白、控制字符或 ..）：${ref}` } });
      return;
    }
    const selection: TargetSelection = { repo, kind: kind as TargetKind, ...(ref ? { ref } : {}) };
    selections.push(selection);
    items.push({ selection });
  });
  return { selections, items };
}

/** 把一条不合法的选择**如实展开**成带 `error` 的 ScopeTarget，而不是让它从列表里消失。 */
export function problemTarget(problem: SelectionProblem): ScopeTarget {
  const kind: TargetKind = TARGET_KINDS.includes(problem.kind as TargetKind) ? (problem.kind as TargetKind) : 'commit';
  return {
    repo: '',
    name: '(没有指定仓库)',
    kind,
    ...(problem.ref ? { ref: problem.ref } : {}),
    label: `无效的选择（targets[${problem.index}]）`,
    commits: [],
    files: [],
    error: problem.error,
  };
}
