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
 *
 * **「哪些勾选合法 / 怎么展开」只有这一份**（真发现 f_bebc7cc4）：工具（`tools/run.ts`）与面板
 * （`panel-rpc/panel-deps.ts`）从前各写一遍谓词，同一份 payload 一边被静默丢掉、一边被接受。
 * 现在两条入口都走 `expandSelectionInput`；不合法的条目**不静默消失**，而是展开成带 `error` 的 target。
 */
import { realpathSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { gitRead, message, mapPool, GIT_CONCURRENCY } from './exec.js';
import { baseBranchOf, scanRepos } from './scan.js';
import { isSafeGitRef, parseSelections, problemTarget } from './selections.js';
import { lines, statusPath, type ScanResult } from './parse.js';
import { isDirectory, listAllFilesUnder } from '../analysis/fs.js';
import { isArtifactPath } from '../domain/skip-dirs.js';
import type { ScopeTarget, TargetSelection } from '../domain/types.js';

export { parseSelections, type SelectionItem, type SelectionProblem } from './selections.js';

const MAX_FILES = 200;
const MAX_COMMITS = 100;

/**
 * `git status --porcelain` 的行**不能 trim**：前两列就是状态码，`\` M a.txt\` trim 一下
 * 前缀就少一格，路径变成 `.txt`——实测踩过，而且看起来"路径就是有点怪"，不容易发现。
 *
 * 真路径的解析（改名取箭头右边、解开 C 引号串）在 `parse.ts` 的 `statusPath` 里：范围的第一格
 * 就是这份路径清单，解析错了整条链都是错的，所以判据只有一份。
 */
const statusPaths = (text: string): string[] =>
  text
    .split('\n')
    .filter((line) => line.length > 3)
    .map(statusPath)
    .filter(Boolean)
    // 插件自己的产物不算被测代码的改动（真发现：跑一次用例之后，"未提交改动"里就多了
    // `.pro-tester/*.test.mjs`，下一次测试的范围把插件痕迹当成了被测改动）。
    .filter((path) => !isArtifactPath(path));

/**
 * 目录条目展开成它下面的文件。
 *
 * 为什么需要：`git status --porcelain` 对"整个目录都是新文件"**只给一行** `?? skills/`（真发现：
 * 范围里于是出现一个目录——探针拿到的是"看这个目录"，而不是"看这些文件"，而 `analysis/scope.ts`
 * 那边按文件判，于是这条范围一个文件都不剩、事实一条不采，报告却只说"这次范围内没有文件"）。
 *
 * 不存在的路径**原样留着**：porcelain 里的 ` D x`（删掉的文件）也是这次改动的一部分，"读不读得了"
 * 由事实层按文件判（`analysis/scope.ts` 用 `isFile`）——不在这里悄悄抹掉一次删除。
 */
async function expandDirs(root: string, paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const path of paths) {
    const abs = resolve(root, path);
    if (!isDirectory(abs)) {
      out.push(path);
      continue;
    }
    for (const file of listAllFilesUnder(abs)) out.push(relative(root, file));
  }
  return out;
}

const SHA_RE = /^[0-9a-f]{40,64}$/i;

async function resolveCommitSha(root: string, ref: string): Promise<string> {
  if (!isSafeGitRef(ref)) throw new Error(`不合法的 git 引用（禁止以 - 开头、空白或 ..）：${ref}`);
  const sha = (await gitRead(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim();
  if (!SHA_RE.test(sha)) throw new Error(`git rev-parse 未返回有效提交哈希：${sha || '(空)'}`);
  return sha;
}

async function filesOfCommit(root: string, sha: string): Promise<string[]> {
  // `--root` 让首个提交也能列出文件（否则 `show --name-only` 对根提交是空的）。
  const out = await gitRead(root, ['show', '--name-only', '--format=', '--root', '--end-of-options', sha]);
  return lines(out).filter((path) => !isArtifactPath(path)).slice(0, MAX_FILES);
}

async function commitsOfRange(root: string, range: string): Promise<{ sha: string; subject: string }[]> {
  const out = await gitRead(root, ['log', `--max-count=${MAX_COMMITS}`, '--format=%H%x09%s', '--end-of-options', range]);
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
      base.files = (await expandDirs(root, statusPaths(status))).slice(0, MAX_FILES);
      base.label = `未提交改动（${base.files.length} 个文件）`;
      return base;
    }
    if (selection.kind === 'commit') {
      const ref = selection.ref ?? 'HEAD';
      const sha = await resolveCommitSha(root, ref);
      const subject = (await gitRead(root, ['log', '-1', '--format=%s', '--end-of-options', sha])).trim();
      base.ref = sha;
      base.commits = [{ sha, subject }];
      base.files = await filesOfCommit(root, sha);
      base.label = `提交 ${sha.slice(0, 8)} ${subject.slice(0, 60)}（${base.files.length} 个文件）`;
      return base;
    }
    // 分支：相对基线。
    const ref = selection.ref ?? repo?.branch ?? 'HEAD';
    if (!isSafeGitRef(ref)) throw new Error(`不合法的分支引用（禁止以 - 开头、空白或 ..）：${ref}`);
    base.ref = ref;
    // 基线**只认真正的基线分支**（main/master/develop/trunk）。这里曾经退到 `repo.commits.at(-1)`——
    // 那是"列表窗口里最老的那条"，而窗口被 `maxCommits` 这样的展示参数截断：同一个选择会随
    // "显示多少条提交"给出 1 条 / 29 条 / 40 条等不同范围，报告里的"改了什么"跟着变。
    const baseBranch = await baseBranchOf(root);
    if (!baseBranch || baseBranch === ref) {
      // 没有基线（或就在基线上）：退化成"这条分支最近一次提交"，并在 label 里**说清为什么**——
      // 不知道基线就说不知道，别拿一个看着像基线的提交去凑范围。
      const sha = await resolveCommitSha(root, ref);
      base.base = baseBranch ?? undefined;
      const single = await singleCommitRange(root, sha, ref);
      base.commits = single.commits;
      base.files = single.files;
      if (single.error) base.error = single.error;
      base.label = single.label(baseBranch);
      return base;
    }
    if (!isSafeGitRef(baseBranch)) throw new Error(`不合法的基线分支名：${baseBranch}`);
    base.base = baseBranch;
    base.commits = await commitsOfRange(root, `${baseBranch}..${ref}`);
    const out = await gitRead(root, ['diff', '--name-only', '--end-of-options', `${baseBranch}...${ref}`]);
    base.files = lines(out).filter((path) => !isArtifactPath(path)).slice(0, MAX_FILES);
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
  // 选择之间互不依赖：并发跑（带上限），别一条条 await（真发现 f_df50268f）。
  return mapPool(selections, GIT_CONCURRENCY, (selection) => expandTarget(selection, scan));
}

/**
 * 面板与工具**共用**的「按提交记录」入口：解析 → 扫描仓库 → 展开。
 *
 * 两条入口调同一个函数，所以同一份 payload 给出的 `scope.targets` 与 `scope.mode` 逐字一致
 * （真发现 f_bebc7cc4）。`cwd` 只是扫描仓库列表用的工作区根，与每条选择的 `repo` 无关。
 */
export async function expandSelectionInput(raw: unknown, cwd: string): Promise<ScopeTarget[]> {
  const { items, selections } = parseSelections(raw);
  if (!items.length) return [];
  const scan = selections.length ? await scanRepos({ cwd }) : { cwd, repos: [], skipped: 0 };
  return mapPool(items, GIT_CONCURRENCY, (item) => ('problem' in item ? Promise.resolve(problemTarget(item.problem)) : expandTarget(item.selection, scan)));
}

/**
 * 「没有可比较的基线」时那条路：拿这条分支最近一次提交自己。
 *
 * **失败不许变成一个看起来正常的结果**（真发现 f_d1943e18）：`git log sha~1..ref` 在**根提交**上
 * 真的会失败（没有父提交），从前 `.catch(() => [])` 把它吞成空数组，label 却写"退化成最近 1 次提交"
 * ——失败与"这次提交确实没有变更"于是不可区分。现在三种结局各说得清：
 *
 * * 正常：`sha~1..ref` 有提交，文件清单来自 `show --root`；
 * * 根提交：**显式**退化成"就这一条提交"，label 写明"没有父提交可比较"；
 * * 其它失败：留 `error`、commits 为空，label 如实说"清单读不出来"，绝不写"最近 1 次提交"。
 */
async function singleCommitRange(root: string, sha: string, ref: string): Promise<{
  commits: { sha: string; subject: string }[];
  files: string[];
  error?: string;
  label: (baseBranch: string | null) => string;
}> {
  const short = sha.slice(0, 8);
  let commits: { sha: string; subject: string }[] = [];
  let rangeError: string | undefined;
  try {
    commits = await commitsOfRange(root, `${sha}~1..${ref}`);
  } catch (error) {
    rangeError = message(error);
  }
  let files: string[] = [];
  let filesError: string | undefined;
  try {
    files = await filesOfCommit(root, sha);
  } catch (error) {
    filesError = message(error);
  }

  const rootCommit = Boolean(rangeError) && /unknown revision|bad revision|ambiguous argument|does not have any commits/i.test(rangeError!);
  if (!rangeError && !filesError) {
    return {
      commits,
      files,
      label: (baseBranch) =>
        baseBranch
          ? `分支 ${ref}（就在基线上：最近 1 次提交 / ${files.length} 个文件）`
          : `分支 ${ref}（找不到基线分支 main/master/develop/trunk：按最近 1 次提交算 / ${files.length} 个文件）`,
    };
  }
  if (rootCommit && !filesError) {
    // 根提交：不假装"相对父提交"，而是明说"这就是仓库的第一个提交，按它自己算"。
    const subject = (await gitRead(root, ['log', '-1', '--format=%s', '--end-of-options', sha]).catch(() => '')).trim();
    return {
      commits: [{ sha, subject }],
      files,
      label: (baseBranch) =>
        baseBranch
          ? `分支 ${ref}（就在基线上；${short} 是仓库的第一个提交，没有父提交可比较：按它自己算 / ${files.length} 个文件）`
          : `分支 ${ref}（找不到基线分支 main/master/develop/trunk；${short} 是仓库的第一个提交，没有父提交可比较：按它自己算 / ${files.length} 个文件）`,
    };
  }
  const reason = rangeError ?? filesError ?? '未知原因';
  return {
    commits: filesError ? [] : commits,
    files: filesError ? [] : files,
    error: `这次提交的清单读不出来（git log ${short}~1..${ref} 失败：${reason}）`,
    label: (baseBranch) =>
      baseBranch
        ? `分支 ${ref}（就在基线上；这次提交的清单读不出来——${reason}）`
        : `分支 ${ref}（找不到基线分支 main/master/develop/trunk；这次提交的清单也读不出来——${reason}）`,
  };
}
