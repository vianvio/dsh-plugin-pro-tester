/**
 * 提交记录：把工作区里有哪些**仓库**、每个仓库里有什么可测的东西列出来。
 *
 * 这是"按提交记录测"那条路的眼睛。产品的判断是：**测试要有来源**——测的是"还没提交的改动"，
 * 还是"某次提交引入的变更"，还是"某条分支相对基线的差异"。这三种的量级、影响面、该看的文件
 * 完全不同，让用户（或模型）点清楚，比让它猜要诚实得多。
 *
 * 一条纪律：**一个仓库坏掉不影响别的**。git 命令失败（不是仓库、权限、损坏）记在这个仓库的
 * `error` 上，其它照常列出来。
 */
import { readdirSync, existsSync, statSync } from 'node:fs';
import { join, basename, sep } from 'node:path';
import { gitRead, message, mapPool, GIT_CONCURRENCY } from './exec.js';
import { parseStatus, type RepoScan, type ScanOptions, type ScanResult } from './parse.js';
import { SKIP_DIRS } from '../domain/skip-dirs.js';

/** 仓库根：`cwd` 自己，或它所在的那个仓库（向上找）。`null` = 不在任何仓库里。 */
export async function repoRootOf(cwd: string): Promise<string | null> {
  try {
    const out = await gitRead(cwd, ['rev-parse', '--show-toplevel']);
    return out.trim() || null;
  } catch {
    return null;
  }
}

/** 这个路径看起来是不是**宿主自己的**目录（DSH 的 profile 目录、某个包的 node_modules）？ */
function looksLikeHostDir(cwd: string): boolean {
  const normalized = `${cwd}${sep}`;
  return normalized.includes(`${sep}.dsh${sep}profiles${sep}`) || normalized.includes(`${sep}node_modules${sep}`);
}

/**
 * 一个仓库都没扫到时**必须给出一句话**：看的是哪个目录、为什么这里没有仓库、下一步该怎么办。
 *
 * 从前这里只有 `repos: []`，于是"看着像没有仓库、实际是看错了目录"和"真的没有仓库"长得一模一样——
 * 用户报的故障（宿主进程的 cwd 是 profile 目录）就是这样藏了很久。
 */
function emptyScanNote(cwd: string, facts: { enclosing: string | null; listed: boolean }): string {
  const reasons: string[] = [];
  const exists = existsSync(cwd);
  let isDir = false;
  try {
    isDir = exists && statSync(cwd).isDirectory();
  } catch {
    isDir = false;
  }
  if (!exists) reasons.push('这个目录不存在');
  else if (!isDir) reasons.push('这不是一个目录');
  else if (!facts.listed) reasons.push('这个目录读不出来（权限？）');
  else if (!facts.enclosing)
    reasons.push('它自己不在任何 git 仓库里（向上找过），它下面一层也没有带 .git 的子目录');

  const hostHint = looksLikeHostDir(cwd)
    ? '这个路径像是**宿主自己的**目录（profile 或某个包的 node_modules），不是会话工作区——多半是调用时没带 cwd、回落到了宿主进程的目录。'
    : '';
  const head = `在 ${cwd} 里一个 git 仓库都没找到${reasons.length ? `：${reasons.join('；')}` : ''}。`;
  return [head, hostHint, '要测哪个工作区就显式传 cwd（默认值是**这次调用所属会话的工作区**）。'].filter(Boolean).join(' ');
}

/**
 * 扫出工作区里的仓库。
 *
 * 找两个地方：`cwd` **所在**的仓库（向上找），以及 `cwd` 下一层里自己就是仓库的目录。
 * 只下一层，因为再深就变成"扫全盘"——一个 monorepo 的每个子包都是仓库时，列出来也选不动。
 */
export async function scanRepos(options: ScanOptions): Promise<ScanResult> {
  const maxRepos = options.maxRepos ?? 12;
  const roots = new Set<string>();
  const enclosing = await repoRootOf(options.cwd);
  if (enclosing) roots.add(enclosing);
  /** 这一层目录列得出来吗（读不动时，空结果的原因不是"这里没有仓库"）。 */
  let listed = true;
  try {
    for (const entry of readdirSync(options.cwd, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const candidate = join(options.cwd, entry.name);
      if (existsSync(join(candidate, '.git'))) roots.add(candidate);
    }
  } catch {
    // 目录读不了不是错误：能列几个列几个。为什么一个都没列出来，由下面的 note 说清楚。
    listed = false;
  }
  const all = [...roots];
  const chosen = all.slice(0, maxRepos);
  // 仓库之间互不依赖：并发跑（带上限），总耗时接近最慢的那个仓库而不是各仓库之和（真发现 f_df50268f）。
  const repos = await mapPool(chosen, GIT_CONCURRENCY, (root) => scanRepo(root, options));
  return {
    cwd: options.cwd,
    repos,
    skipped: Math.max(0, all.length - chosen.length),
    // 空手而归时必须带一句诊断——**空数组不能当成"这里没有仓库"的答案**（见 `parse.ts` 的 `note`）。
    ...(repos.length ? {} : { note: emptyScanNote(options.cwd, { enclosing, listed }) }),
  };
}

/** 一个仓库的摘要。任何一步失败都记成这个仓库的 `error`，不抛。 */
export async function scanRepo(root: string, options: Pick<ScanOptions, 'maxCommits' | 'maxBranches'> = {}): Promise<RepoScan> {
  const maxCommits = options.maxCommits ?? 30;
  const maxBranches = options.maxBranches ?? 20;
  const base: RepoScan = { root, name: basename(root) || root, branch: null, uncommitted: null, branches: [], commits: [] };
  try {
    // `--abbrev-ref HEAD` 在 detached 时回 `HEAD`：那不是一个分支名，如实记 null。
    // 空仓库（还没有任何提交）连 HEAD 都没有——那不是错误，只是"什么都还没提交"。
    try {
      const head = (await gitRead(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      base.branch = head && head !== 'HEAD' ? head : null;
    } catch (error) {
      const text = message(error);
      if (!/ambiguous argument|unknown revision|does not have any commits/i.test(text)) throw error;
      base.branch = null;
    }

    // 三条读数是独立的（status / branch / log 谁都不依赖谁）：并发跑，别一条条 await（真发现 f_df50268f）。
    // `base.error` 的归属仍然是"这个仓库"——谁失败谁把原因拼上去（JS 单线程，拼接不会撕裂）。
    const statusJob = (async (): Promise<void> => {
      try {
        base.uncommitted = parseStatus(await gitRead(root, ['status', '--porcelain']));
      } catch (error) {
        base.error = `git status 失败：${message(error)}`;
      }
    })();

    const branchJob = (async (): Promise<void> => {
      try {
        // **注意**：`git branch --format` 不展开 `%x09`（`git log --format` 才会）——实测过：
        // 用它做分隔符会得到字面量 `%x09`，于是整行列成一整块。这里用真的制表符。
        const format = '%(refname:short)\t%(objectname:short)\t%(subject)\t%(committerdate:short)';
        const out = await gitRead(root, ['branch', '--format=' + format, '--sort=-committerdate']);
        const current = base.branch;
        base.branches = out
          .split('\n')
          .filter(Boolean)
          .slice(0, maxBranches)
          .map((line) => {
            const [name = '', objectname = '', subject = '', date = ''] = line.split('\t');
            return { name, current: name === current, head: objectname, subject, date };
          });
      } catch (error) {
        base.error = `${base.error ? `${base.error}；` : ''}git branch 失败：${message(error)}`;
      }
    })();

    const logJob = (async (): Promise<void> => {
      try {
        const format = '%H%x09%h%x09%s%x09%an%x09%ad%x09%D';
        const out = await gitRead(root, ['log', `--max-count=${maxCommits}`, '--date=short', '--format=' + format]);
        base.commits = out
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const [sha = '', short = '', subject = '', author = '', date = '', refs = ''] = line.split('\t');
            return { sha, short, subject, author, date, ...(refs.trim() ? { refs: refs.trim() } : {}) };
          });
      } catch (error) {
        // 空仓库（还没有任何提交）：这不是错误，只是没有提交可列。
        const text = message(error);
        if (!/does not have any commits yet|unknown revision|bad default revision/i.test(text)) {
          base.error = `${base.error ? `${base.error}；` : ''}git log 失败：${text}`;
        }
      }
    })();

    await Promise.all([statusJob, branchJob, logJob]);
  } catch (error) {
    base.error = message(error);
  }
  return base;
}

/** 基线分支：找第一个存在的常见主干名。找不到就交给调用方（通常退回仓库的第一个提交）。 */
export async function baseBranchOf(root: string, candidates = ['main', 'master', 'develop', 'trunk']): Promise<string | null> {
  // 候选之间互不依赖：并发问，再按候选顺序取第一个存在的（语义与串行版本一致）。
  const found = await mapPool(candidates, GIT_CONCURRENCY, async (name) => {
    try {
      await gitRead(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
      return name;
    } catch {
      return null;
    }
  });
  return found.find((name): name is string => name !== null) ?? null;
}
