/**
 * 把"用户/模型选中的东西"变成一次测试的**具体范围**。
 *
 * 面板上选的是三样东西之一：**未提交改动**、**某次提交**、**某条分支**。它们的含义不同，
 * 展开成什么也就不同——这正是要先写清楚的部分：
 *
 * * 未提交改动 → 工作区当前的文件清单（还没进历史，所以"测它"是最紧的反馈回路）；
 * * 某次提交 → 那次提交自己引入的变更（`git show` 的文件清单）；
 * * 某条分支 → 它**相对基线**的差异（与主干的分叉点之后的所有提交与文件）。
 *
 * 展开出来的 `files` 会喂给探针：它们因此不是"随便看看这个目录"，而是"看这些刚改过的文件"。
 * 展开失败不致命——`error` 会写进 target，面板与报告都照实说，绝不假装范围很明确。
 */
import { realpathSync } from 'node:fs';
import { baseBranchOf, gitRead, type ScanResult } from './git.js';
import type { ScopeTarget, TargetKind, TargetSelection } from './model.js';

const MAX_FILES = 200;
const MAX_COMMITS = 100;

const lines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);
/**
 * `git status --porcelain` 的行**不能 trim**：前两列就是状态码，`\` M a.txt\` trim 一下
 * 前缀就少一格，路径变成 `.txt`——实测踩过，而且看起来"路径就是有点怪"，不容易发现。
 */
const statusPaths = (text: string): string[] =>
  text
    .split('\n')
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3).trim())
    .filter(Boolean);

async function filesOfCommit(root: string, sha: string): Promise<string[]> {
  // `--root` 让首个提交也能列出文件（否则 `show --name-only` 对根提交是空的）。
  const out = await gitRead(root, ['show', '--name-only', '--format=', '--root', sha]);
  return lines(out).slice(0, MAX_FILES);
}

async function commitsOfRange(root: string, range: string): Promise<{ sha: string; subject: string }[]> {
  const out = await gitRead(root, ['log', `--max-count=${MAX_COMMITS}`, '--format=%H%x09%s', range]);
  return lines(out).map((line) => {
    const [sha = '', subject = ''] = line.split('\t');
    return { sha, subject };
  });
}

/** 展开一个选择。**不抛**：失败的结构里带 `error`。 */
export async function expandTarget(selection: TargetSelection, scan: ScanResult): Promise<ScopeTarget> {
  // 同一个仓库可能有两种拼法（macOS 的 `/tmp` 与 `/private/tmp`、符号链接的工作区），
  // 所以比较用 realpath：匹配不上会让这个 target 失去它的名字与分支（`name` 变成整条路径）。
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const repo =
    scan.repos.find((candidate) => real(candidate.root) === real(selection.repo)) ??
    scan.repos.find((candidate) => candidate.name === selection.repo) ??
    (scan.repos.length === 1 ? scan.repos[0] : undefined);
  const root = repo?.root ?? selection.repo;
  const name = repo?.name ?? root;
  const base: ScopeTarget = { repo: root, name, kind: selection.kind, ...(selection.ref ? { ref: selection.ref } : {}), label: '', commits: [], files: [] };
  try {
    if (selection.kind === 'uncommitted') {
      const status = await gitRead(root, ['status', '--porcelain']);
      base.files = statusPaths(status).slice(0, MAX_FILES);
      base.label = `未提交改动（${base.files.length} 个文件）`;
      return base;
    }
    if (selection.kind === 'commit') {
      const ref = selection.ref ?? 'HEAD';
      const sha = (await gitRead(root, ['rev-parse', ref])).trim();
      const subject = (await gitRead(root, ['log', '-1', '--format=%s', sha])).trim();
      base.ref = sha;
      base.commits = [{ sha, subject }];
      base.files = await filesOfCommit(root, sha);
      base.label = `提交 ${sha.slice(0, 8)} ${subject.slice(0, 60)}（${base.files.length} 个文件）`;
      return base;
    }
    // 分支：相对基线。
    const ref = selection.ref ?? repo?.branch ?? 'HEAD';
    base.ref = ref;
    const baseBranch = (await baseBranchOf(root)) ?? (await repo?.commits.at(-1)?.sha) ?? null;
    if (!baseBranch || baseBranch === ref) {
      // 在主干上（或找不到基线）：退化成"这条分支最近一次提交"。
      const sha = (await gitRead(root, ['rev-parse', ref])).trim();
      base.commits = await commitsOfRange(root, `${sha}~1..${ref}`).catch(() => []);
      base.files = await filesOfCommit(root, sha).catch(() => []);
      base.base = baseBranch ?? undefined;
      base.label = `分支 ${ref}（在基线上：最近 1 次提交 / ${base.files.length} 个文件）`;
      return base;
    }
    base.base = baseBranch;
    base.commits = await commitsOfRange(root, `${baseBranch}..${ref}`);
    const out = await gitRead(root, ['diff', '--name-only', `${baseBranch}...${ref}`]);
    base.files = lines(out).slice(0, MAX_FILES);
    base.label = `分支 ${ref} 相对 ${baseBranch}（${base.commits.length} 个提交 / ${base.files.length} 个文件）`;
    return base;
  } catch (error) {
    base.label = `${selection.kind === 'commit' ? '提交' : selection.kind === 'branch' ? '分支' : '未提交改动'} ${selection.ref ?? ''}`.trim();
    base.error = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return base;
  }
}

/** 一次展开多个选择；同一个仓库的多个选择各算一条（面板上就是多条勾选）。 */
export async function expandTargets(selections: TargetSelection[], scan: ScanResult): Promise<ScopeTarget[]> {
  const targets: ScopeTarget[] = [];
  for (const selection of selections) targets.push(await expandTarget(selection, scan));
  return targets;
}

/** 给探针看的一句话范围描述。**这是"测试要有来源"落地的地方**。 */
export function describeTargets(targets: ScopeTarget[]): string {
  if (!targets.length) return '';
  return targets
    .map((target) => {
      const where = `仓库 ${target.name}（${target.repo}）`;
      if (target.error) return `${where}：${target.label} —— **展开失败：${target.error}**（先把它修好再看，别猜）`;
      const parts = [`${where}：${target.label}`];
      if (target.base) parts.push(`基线：${target.base}`);
      if (target.commits.length) parts.push(`提交：${target.commits.slice(0, 20).map((commit) => `${commit.sha.slice(0, 8)} ${commit.subject.slice(0, 50)}`).join('；')}`);
      if (target.files.length) parts.push(`改动文件：${target.files.slice(0, 40).join(', ')}${target.files.length > 40 ? ` …（共 ${target.files.length} 个）` : ''}`);
      return parts.join('\n  ');
    })
    .join('\n');
}

export type { ScopeTarget, TargetKind };
