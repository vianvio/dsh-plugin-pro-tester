/**
 * `.gitignore` 过滤与可观测报告。
 *
 * 两条原则：
 * 1. **以 git 自己的判据为准**（`git check-ignore --no-index` / `git ls-files --ignored`），
 *    不手写半吊子通配符解析器；
 * 2. **机制是否生效必须可观测**：能跑 `git check-ignore` 时记下生效与过滤计数；无 git 或非 git
 *    仓库时明确报告降级原因，绝不静默当成"没有忽略任何文件"。
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
export { parseWhereLocation } from '../domain/finding.js';

export interface IgnoreReport {
  mechanism: 'git-check-ignore' | 'unavailable';
  reason?: string;
  filteredCount: number;
}

export interface GitIgnoreChecker {
  readonly mechanism: 'git-check-ignore' | 'unavailable';
  readonly reason?: string;
  /** 过滤一组路径（绝对或相对 root），返回未忽略与被忽略的两组，并累计过滤数。 */
  filterPaths(paths: string[]): { kept: string[]; ignored: string[] };
  /** 单个路径是否被 `.gitignore` 忽略。 */
  isIgnored(targetPath: string): boolean;
  /** 单个目录是否被 `.gitignore` 忽略（用于目录走查提前剪枝，避免走进几万文件的目录）。 */
  isIgnoredDir(dirPath: string): boolean;
  /** 可观测报告：供事实采集层写入探针输入。 */
  report(): IgnoreReport;
}

const MAX_BUFFER = 8 * 1024 * 1024;
const toPosix = (p: string): string => (sep === '\\' ? p.replaceAll('\\', '/') : p);

function findGitToplevel(dir: string): { ok: true; root: string } | { ok: false; reason: string } {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 1024 * 1024,
    }).toString('utf8').trim();
    return out ? { ok: true, root: out } : { ok: false, reason: 'git rev-parse 返回为空' };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const reason = /ENOENT/.test(msg)
      ? '环境里没有安装 git'
      : /not a git repository/i.test(msg)
        ? '当前目录不在 git 仓库内'
        : `git rev-parse 失败：${msg.split('\n')[0]?.slice(0, 120) ?? '未知错误'}`;
    return { ok: false, reason };
  }
}

/** 一次 `git check-ignore --no-index -z --stdin` 批量判定。返回被忽略的相对路径集合。 */
function runCheckIgnore(gitRoot: string, relPaths: string[]): Set<string> {
  if (!relPaths.length) return new Set();
  const input = relPaths.join('\0');
  try {
    const out = execFileSync('git', ['check-ignore', '--no-index', '-z', '--stdin'], {
      cwd: gitRoot,
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: MAX_BUFFER,
    }).toString('utf8');
    return new Set(out.split('\0').filter(Boolean));
  } catch (error) {
    // exit code 1 表示"没有任何路径被忽略"，属于正常结果。
    const status = (error as { status?: number; stdout?: Buffer | string }).status;
    if (status === 1) return new Set();
    const stdout = (error as { stdout?: Buffer | string }).stdout;
    if (stdout) {
      const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout);
      const parsed = text.split('\0').filter(Boolean);
      if (parsed.length) return new Set(parsed);
    }
    return new Set();
  }
}

/** 列出被 `.gitignore` 忽略的未跟踪目录（相对 gitRoot 的 POSIX 路径），用于走查前剪枝。 */
function listIgnoredDirs(gitRoot: string): Set<string> {
  try {
    const out = execFileSync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], {
      cwd: gitRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: MAX_BUFFER,
    }).toString('utf8');
    const dirs = new Set<string>();
    for (const entry of out.split('\0')) {
      if (!entry || !entry.endsWith('/')) continue;
      dirs.add(entry.slice(0, -1));
    }
    return dirs;
  } catch {
    return new Set();
  }
}

const safeRealpath = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

export function createGitIgnoreChecker(root: string): GitIgnoreChecker {
  const absRoot = safeRealpath(root);
  const top = findGitToplevel(absRoot);
  if (!top.ok) {
    return {
      mechanism: 'unavailable',
      reason: top.reason,
      filterPaths: (paths) => ({ kept: [...paths], ignored: [] }),
      isIgnored: () => false,
      isIgnoredDir: () => false,
      report: () => ({ mechanism: 'unavailable', reason: top.reason, filteredCount: 0 }),
    };
  }

  const gitRoot = safeRealpath(top.root);
  const cache = new Map<string, boolean>();
  const filteredSet = new Set<string>();
  let dirCache: Set<string> | undefined;

  const toRel = (targetPath: string): string | undefined => {
    const abs = safeRealpath(resolve(absRoot, targetPath));
    const rel = toPosix(relative(gitRoot, abs));
    if (!rel || rel === '.' || rel.startsWith('..')) return undefined;
    return rel;
  };

  const filterPaths = (paths: string[]): { kept: string[]; ignored: string[] } => {
    const unchecked: string[] = [];
    const relByPath = new Map<string, string>();
    for (const p of paths) {
      const rel = toRel(p);
      if (!rel) continue;
      relByPath.set(p, rel);
      if (!cache.has(rel)) unchecked.push(rel);
    }
    if (unchecked.length) {
      const unique = [...new Set(unchecked)];
      const ignoredRels = runCheckIgnore(gitRoot, unique);
      for (const rel of unique) cache.set(rel, ignoredRels.has(rel));
    }
    const kept: string[] = [];
    const ignored: string[] = [];
    for (const p of paths) {
      const rel = relByPath.get(p);
      if (rel && cache.get(rel)) {
        ignored.push(p);
        filteredSet.add(rel);
      } else {
        kept.push(p);
      }
    }
    return { kept, ignored };
  };

  const isIgnored = (targetPath: string): boolean => {
    const rel = toRel(targetPath);
    if (!rel) return false;
    if (!cache.has(rel)) {
      const hit = runCheckIgnore(gitRoot, [rel]).has(rel);
      cache.set(rel, hit);
    }
    const result = cache.get(rel) === true;
    if (result) filteredSet.add(rel);
    return result;
  };

  const isIgnoredDir = (dirPath: string): boolean => {
    if (!dirCache) {
      dirCache = listIgnoredDirs(gitRoot);
    }
    const rel = toRel(dirPath);
    if (!rel) return false;
    // 逐级检查 rel 与其所有祖先前缀是否在忽略目录集中（解决嵌套忽略子目录漏判，且仅在实际剪枝命中时计入 filteredSet）。
    let cur = rel;
    while (cur) {
      if (dirCache.has(cur)) {
        filteredSet.add(rel);
        return true;
      }
      const slash = cur.lastIndexOf('/');
      if (slash <= 0) break;
      cur = cur.slice(0, slash);
    }
    return false;
  };

  return {
    mechanism: 'git-check-ignore',
    filterPaths,
    isIgnored,
    isIgnoredDir,
    report: () => ({ mechanism: 'git-check-ignore', filteredCount: filteredSet.size }),
  };
}

/** 快捷判定：单条路径在 `repoRoot` 下是否被 `.gitignore` 忽略。 */
export function isPathIgnored(repoRoot: string, targetPath: string): boolean {
  return createGitIgnoreChecker(repoRoot).isIgnored(targetPath);
}
