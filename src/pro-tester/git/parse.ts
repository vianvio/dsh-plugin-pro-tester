/**
 * 提交记录的**形状与解析**：面板要列的三组（未提交 / 分支 / 历史提交）长什么样，
 * 以及 `git status --porcelain` 怎么读。
 *
 * 这里只有类型与纯解析，没有 IO——解析错了（比如把 ` M a.txt` 的路径 trim 成 `.txt`）
 * 会让整个"按提交记录测"从范围开始就是错的，所以它必须能被单测直接钉住。
 */
import { isArtifactPath } from '../domain/skip-dirs.js';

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
  /**
   * 一个仓库都没扫到时，**说清楚看的是哪个目录、为什么没找到**。
   *
   * 空数组本身不是答案：它把"看错目录"伪装成"这个工作区没有仓库"，用户与模型都会照着这个错结论往下走
   * （用户报的真实故障：宿主进程的 cwd 是 profile 目录，`repos` 永远是 `[]` 而一切看起来正常）。
   */
  note?: string;
}

/**
 * `git status --porcelain` 的机器可读形式：`XY path`。
 *
 * **前两列是状态码，不能 trim 整行**——`\` M a.txt\` trim 一下前缀就少一格，路径变成 `.txt`。
 * 实测踩过，而且看起来"路径就是有点怪"，不容易发现。
 */
export function parseStatus(porcelain: string): RepoUncommitted | null {
  const lines = porcelain
    .split('\n')
    .filter((line) => line.length > 0)
    // 插件自己在被测仓库里落下的东西（`.pro-tester/`、`.probes/`）不是被测代码的改动：
    // **范围**那一侧早就滤掉了（`targets.ts`），这里不滤就会出现"面板说 3 处改动、范围里只有 1 个
    // 文件"——同一份 porcelain 读出两种答案（真发现 f_d873668c 的另一半）。判据只有一份
    // （`domain/skip-dirs.ts` 的 `isArtifactPath`），两边读同一份。
    .filter((line) => !isArtifactPath(statusPath(line)));
  if (!lines.length) return null;
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  const sample: string[] = [];
  for (const line of lines) {
    // 统计看状态码，取样看**真路径**（改名行是箭头右边那个）——同一行的两部分各取所需。
    const code = line.slice(0, 2);
    if (code === '??') untracked += 1;
    else {
      if (code[0] !== ' ' && code[0] !== '?' && code[0] !== '!') staged += 1;
      if (code[1] !== ' ' && code[1] !== '?' && code[1] !== '!') unstaged += 1;
    }
    if (sample.length < 8) sample.push(statusPath(line));
  }
  return { staged, unstaged, untracked, files: lines.length, sample };
}

/**
 * `git status --porcelain` 一行里的**真路径**。
 *
 * 三个坑都实测过（都会让"这次改了哪些文件"悄悄少掉）：
 *
 * * **改名/复制**：`R  old -> new`（相似度后缀形如 `R100 old -> new`）——真路径是箭头右边那个。
 *   直接 `slice(3)` 拿到的是 `old -> new` 一整串，下游 `existsSync` 一过滤就没了；
 * * **C 引号串**：含特殊字符/非 ASCII 的路径会被输出成 `"a/\346\226\207.md"`。我们在 `gitRead`
 *   里已经关了 `core.quotePath`，但别人给的 porcelain 文本（测试、粘贴、旧缓存）仍可能带引号；
 * * **路径自己含 ` -> `**：git 会把它整条引号起来（`?? "a -> b.ts"`）。**只有改名/复制行的箭头才是
 *   分隔符**，而且必须在引号外找——否则 `"a -> b.ts"` 会被切成 `b.ts"`，这就是那次"范围声明 2 个、
 *   磁盘上只找到 1 个"。
 */
export function statusPath(line: string): string {
  const rest = line.slice(3);
  const path = isRenameLike(line.slice(0, 2)) ? afterRenameArrow(rest) : rest;
  return unquotePath(path.trim());
}

/** 改名/复制行：两列状态码里有 R/C（`R `、`RM`、`C ` …）。 */
const isRenameLike = (code: string): boolean => code.includes('R') || code.includes('C');

/** 在**引号外**找最后一个 ` -> `（改名行的 old -> new 分隔符），返回右边那半；找不到就原样返回。 */
function afterRenameArrow(rest: string): string {
  let inQuotes = false;
  let split = -1;
  for (let i = 0; i < rest.length; i += 1) {
    const char = rest[i]!;
    if (inQuotes && char === '\\') {
      i += 1; // 引号串里的转义序列：下一个字符不是引号开关（`\"` 不许把引号串提前关掉）
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && rest.startsWith(' -> ', i)) split = i + 4;
  }
  return split >= 0 ? rest.slice(split) : rest;
}

/** 解开 git 的 C 引号串（`\nnn` 八进制、`\t` 这类转义）；不是引号串就原样返回。 */
export function unquotePath(path: string): string {
  if (path.length < 2 || !path.startsWith('"') || !path.endsWith('"')) return path;
  const body = path.slice(1, -1);
  const bytes: number[] = [];
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]!;
    if (char !== '\\') {
      bytes.push(...Buffer.from(char, 'utf8'));
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) break;
    i += 1;
    if (next >= '0' && next <= '7') {
      let octal = next;
      while (octal.length < 3 && body[i + 1] !== undefined && body[i + 1]! >= '0' && body[i + 1]! <= '7') {
        octal += body[i + 1]!;
        i += 1;
      }
      bytes.push(parseInt(octal, 8) & 0xff);
      continue;
    }
    if (simple[next] !== undefined) bytes.push(simple[next]!);
  }
  return Buffer.from(bytes).toString('utf8');
}

/** 从一个仓库里取路径清单的行（targets 展开用）。 */
export const lines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);
