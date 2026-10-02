/**
 * 提交记录的**形状与解析**：面板要列的三组（未提交 / 分支 / 历史提交）长什么样，
 * 以及 `git status --porcelain` 怎么读。
 *
 * 这里只有类型与纯解析，没有 IO——解析错了（比如把 ` M a.txt` 的路径 trim 成 `.txt`）
 * 会让整个"按提交记录测"从范围开始就是错的，所以它必须能被单测直接钉住。
 */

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

/**
 * `git status --porcelain` 的机器可读形式：`XY path`。
 *
 * **前两列是状态码，不能 trim 整行**——`\` M a.txt\` trim 一下前缀就少一格，路径变成 `.txt`。
 * 实测踩过，而且看起来"路径就是有点怪"，不容易发现。
 */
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

/** 从一个仓库里取路径清单的行（targets 展开用）。 */
export const lines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);
