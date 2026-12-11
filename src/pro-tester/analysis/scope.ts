/**
 * 把"这次测试的范围"翻译成事实工具能跑的作用域。
 *
 * 范围有三种来源（提交记录 / paths / 整个仓库），事实工具不该各写一遍解析：
 *
 * * 提交记录：每个 target 一个作用域（仓库根 + 它改动过的文件）——"测这次改动"的事实就该只看这些文件；
 * * paths：目录展开成文件、文件就用它自己；仓库根从最近的 `.git`/`package.json` 往上找；
 * * 都没给：整个仓库（有界），并如实说这是"全仓"而不是某次改动。
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { findRepoRoot, isBinaryFile, isDirectory, isFile, isOversized, isSourceFile, listFilesUnder } from './fs.js';
import { createGitIgnoreChecker } from './gitignore.js';
import type { Run } from '../domain/types.js';
import type { FactScope } from './types.js';

export function scopesOfRun(run: Run, cwd = process.cwd()): FactScope[] {
  const scopes: FactScope[] = [];

  // 1) 提交记录那条路：每个 target 一个作用域。
  for (const target of run.scope.targets ?? []) {
    // **按文件判**（`isFile`）：porcelain 里可能有目录条目（`?? skills/`）或已被删掉的文件——
    // 目录喂给事实层会读成 EISDIR / 被静默跳过（真发现）。
    // 同时挡掉二进制文件（图片/字体/压缩包/含 NUL 字节的文件）与超限大文件：
    // 它们不是文本源码，放进作用域既会污染语言覆盖统计，又会被 duplicates/对象字面量正则扫出乱码甚至 `\u0000`（真事故）。
    const checker = createGitIgnoreChecker(target.repo);
    const raw = target.files
      .map((file) => resolve(target.repo, file))
      .filter((file) => isFile(file) && !isOversized(file) && !isBinaryFile(file));
    const files = checker.filterPaths(raw).kept;
    if (files.length) scopes.push({ root: target.repo, files, repoRoot: findRepoRoot(target.repo), ignore: checker.report() });
  }
  if (scopes.length) return scopes;

  // 2) paths：目录展开，文件直接用（被 `.gitignore` 忽略的路径直接挡在范围外）。
  if (run.scope.paths.length) {
    const base = resolve(run.scope.repo ?? cwd);
    const repoRoot = findRepoRoot(base);
    const checker = createGitIgnoreChecker(repoRoot);
    const files: string[] = [];
    let root: string | undefined = run.scope.repo ? resolve(run.scope.repo) : undefined;
    for (const path of run.scope.paths) {
      const abs = resolve(run.scope.repo ?? cwd, path);
      if (checker.isIgnored(abs)) continue;
      const isDir = isDirectory(abs);
      if (isDir) {
        files.push(...listFilesUnder(abs, 2000, checker));
        root = root ?? abs;
      } else if (isSourceFile(abs) && !isOversized(abs) && !isBinaryFile(abs)) {
        files.push(abs);
        root = root ?? dirname(abs);
      }
    }
    if (files.length) {
      const unique = checker.filterPaths([...new Set(files)]).kept;
      scopes.push({ root: root ?? cwd, files: unique, repoRoot: findRepoRoot(run.scope.repo ?? root ?? cwd), ignore: checker.report() });
    }
  }
  if (scopes.length) return scopes;

  // 3) 什么范围都没给：整个仓库（有界）。
  //
  // 兜底必须和上面同一条判据：**`repo ?? cwd`**。只认 `repo` 的话，"按描述"那条路（scope 里既没有
  // repo 也没有 paths/targets）会解析出 0 个作用域——事实一条不采，时间线上只写一句"采集了 0 条事实"，
  // 看起来像"这个仓库没什么可说的"，实际是范围根本没解析出来（2026-10-02 真跑就是这个形状）。
  const repo = resolve(run.scope.repo ?? cwd);
  if (!existsSync(repo)) return scopes;
  const repoRoot = findRepoRoot(repo);
  const checker = createGitIgnoreChecker(repoRoot);
  scopes.push({ root: repo, files: listFilesUnder(repo, 2000, checker), repoRoot, ignore: checker.report() });
  return scopes;
}

/** 过滤 `run.scope.paths` 里被 `.gitignore` 忽略的条目，防止忽略目录名原样泄漏进探针提示词（单次批量 filterPaths）。 */
export function visibleScopePaths(repo: string | undefined, paths: string[], cwd = process.cwd()): string[] {
  if (!paths.length) return [];
  const base = resolve(repo ?? cwd);
  const checker = createGitIgnoreChecker(findRepoRoot(base));
  const absByEntry = paths.map((entry) => ({ entry, abs: resolve(base, entry) }));
  const kept = new Set(checker.filterPaths(absByEntry.map((item) => item.abs)).kept);
  return absByEntry.filter((item) => kept.has(item.abs)).map((item) => item.entry);
}
