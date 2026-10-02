/**
 * 提交记录：把工作区里有哪些**仓库**、每个仓库里有什么可测的东西列出来。
 *
 * 这是"按提交记录测"那条路的眼睛。产品的判断是：**测试要有来源**——测的是"还没提交的改动"，
 * 还是"某次提交引入的变更"，还是"某条分支相对基线的差异"。这三种的量级、影响面、该看的文件
 * 完全不同，让用户（或模型）点清楚，比让它猜要诚实得多。
 *
 * 两条纪律：
 *
 * * **一个仓库坏掉不影响别的**：git 命令失败（不是仓库、权限、损坏）记在这个仓库的 `error` 上，
 *   其它照常列出来。
 * * **只读**：这里只跑 `rev-parse` / `status` / `branch` / `log` / `diff --name-only`，不写任何东西。
 *   探测别人的仓库时改状态是不可接受的（`git status` 会刷新索引时间戳，这是 git 自己的行为）。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const run = promisify(execFile);

export interface RepoUncommitted {
  staged: number;
  unstaged: number;
  untracked: number;
  files: number;
  /** 前几个路径，面板上做提示用。 */
  sample: string[];
}

export interface RepoBranch {
  name: string;
  current: boolean;
  head: string;
  subject: string;
  date: string;
}

export interface RepoCommit {
  sha: string;
  short: string;
  subject: string;
  author: string;
  date: string;
  refs?: string;
}

export interface RepoScan {
  root: string;
  name: string;
  /** 当前分支；detached HEAD 时是 `null`（面板要如实说，不能编一个名字）。 */
  branch: string | null;
  uncommitted: RepoUncommitted | null;
  branches: RepoBranch[];
  commits: RepoCommit[];
  error?: string;
}

export interface ScanOptions {
  cwd: string;
  /** 最多列几个仓库（工作区里常有一堆）——超出的如实说被截断了。 */
  maxRepos?: number;
  /** 每个仓库列多少条提交。 */
  maxCommits?: number;
  /** 每个仓库列多少条分支。 */
  maxBranches?: number;
}

export interface ScanResult {
  cwd: string;
  repos: RepoScan[];
  /** 仓库数量超过上限时，被截掉多少。 */
  skipped: number;
}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', 'vendor', '.git', '.venv', 'venv', '__pycache__']);

async function git(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024): Promise<string> {
  const { stdout } = await run('git', args, { cwd, maxBuffer, windowsHide: true });
  return stdout;
}

/** `git status --porcelain` 的机器可读形式：`XY path`。 */
export function parseStatus(porcelain: string): RepoUncommitted | null {
  const lines = porcelain.split('\n').filter((line) => line.length > 0);
  if (!lines.length) return null;
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  const sample: string[] = [];
  for (const line of lines) {
    const code = line.slice(0, 2);
    const path = line.slice(3).trim();
    if (code === '??') untracked += 1;
    else {
      if (code[0] !== ' ' && code[0] !== '?' && code[0] !== '!') staged += 1;
      if (code[1] !== ' ' && code[1] !== '?' && code[1] !== '!') unstaged += 1;
    }
    if (sample.length < 8) sample.push(path);
  }
  return { staged, unstaged, untracked, files: lines.length, sample };
}

/** 仓库根：`cwd` 自己，或它所在的那个仓库（向上找）。`null` = 不在任何仓库里。 */
export async function repoRootOf(cwd: string): Promise<string | null> {
  try {
    const out = await git(cwd, ['rev-parse', '--show-toplevel']);
    return out.trim() || null;
  } catch {
    return null;
  }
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
  try {
    for (const entry of readdirSync(options.cwd, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const candidate = join(options.cwd, entry.name);
      if (existsSync(join(candidate, '.git'))) roots.add(candidate);
    }
  } catch {
    // 目录读不了不是错误：能列几个列几个。
  }
  const all = [...roots];
  const chosen = all.slice(0, maxRepos);
  const repos: RepoScan[] = [];
  for (const root of chosen) repos.push(await scanRepo(root, options));
  return { cwd: options.cwd, repos, skipped: Math.max(0, all.length - chosen.length) };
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
      const head = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      base.branch = head && head !== 'HEAD' ? head : null;
    } catch (error) {
      const text = message(error);
      if (!/ambiguous argument|unknown revision|does not have any commits/i.test(text)) throw error;
      base.branch = null;
    }

    try {
      base.uncommitted = parseStatus(await git(root, ['status', '--porcelain']));
    } catch (error) {
      base.error = `git status 失败：${message(error)}`;
    }

    try {
      // **注意**：`git branch --format` 不展开 `%x09`（`git log --format` 才会）——实测过：
      // 用它做分隔符会得到字面量 `%x09`，于是整行列成一整块。这里用真的制表符。
      const format = '%(refname:short)\t%(objectname:short)\t%(subject)\t%(committerdate:short)';
      const out = await git(root, ['branch', '--format=' + format, '--sort=-committerdate']);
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

    try {
      const format = '%H%x09%h%x09%s%x09%an%x09%ad%x09%D';
      const out = await git(root, ['log', `--max-count=${maxCommits}`, '--date=short', '--format=' + format]);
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
  } catch (error) {
    base.error = message(error);
  }
  return base;
}

/** 基线分支：找第一个存在的常见主干名。找不到就交给调用方（通常退回仓库的第一个提交）。 */
export async function baseBranchOf(root: string, candidates = ['main', 'master', 'develop', 'trunk']): Promise<string | null> {
  for (const name of candidates) {
    try {
      await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
      return name;
    } catch {
      // 试下一个
    }
  }
  return null;
}

/** 跑一条只读的 git 命令（`targets.ts` 用它取 diff 文件清单）。 */
export async function gitRead(root: string, args: string[]): Promise<string> {
  return git(root, args);
}

function message(error: unknown): string {
  if (error && typeof error === 'object') {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === 'string' && stderr.trim()) return stderr.trim().split('\n')[0]!;
    const text = (error as { message?: unknown }).message;
    if (typeof text === 'string') return text.split('\n')[0]!;
  }
  return String(error);
}
