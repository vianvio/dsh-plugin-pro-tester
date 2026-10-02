/**
 * 把"这次测试的范围"翻译成事实工具能跑的作用域。
 *
 * 范围有三种来源（提交记录 / paths / 整个仓库），事实工具不该各写一遍解析：
 *
 * * 提交记录：每个 target 一个作用域（仓库根 + 它改动过的文件）——"测这次改动"的事实就该只看这些文件；
 * * paths：目录展开成文件、文件就用它自己；仓库根从最近的 `.git`/`package.json` 往上找；
 * * 都没给：整个仓库（有界），并如实说这是"全仓"而不是某次改动。
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { findRepoRoot, isSourceFile, listFilesUnder } from './fs.js';
import type { Run } from '../domain/types.js';
import type { FactScope } from './types.js';

export function scopesOfRun(run: Run, cwd = process.cwd()): FactScope[] {
  const scopes: FactScope[] = [];

  // 1) 提交记录那条路：每个 target 一个作用域。
  for (const target of run.scope.targets ?? []) {
    const files = target.files.map((file) => resolve(target.repo, file)).filter((file) => existsSync(file));
    if (files.length) scopes.push({ root: target.repo, files, repoRoot: findRepoRoot(target.repo) });
  }
  if (scopes.length) return scopes;

  // 2) paths：目录展开，文件直接用。
  if (run.scope.paths.length) {
    const files: string[] = [];
    let root: string | undefined = run.scope.repo ? resolve(run.scope.repo) : undefined;
    for (const path of run.scope.paths) {
      const abs = resolve(run.scope.repo ?? cwd, path);
      let isDir = false;
      try {
        isDir = statSync(abs).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        files.push(...listFilesUnder(abs));
        root = root ?? abs;
      } else if (isSourceFile(abs)) {
        files.push(abs);
        root = root ?? dirname(abs);
      }
    }
    if (files.length) {
      const unique = [...new Set(files)];
      scopes.push({ root: root ?? cwd, files: unique, repoRoot: findRepoRoot(run.scope.repo ?? root ?? cwd) });
    }
  }
  if (scopes.length) return scopes;

  // 3) 什么范围都没给：整个仓库（有界）。
  const repo = run.scope.repo ? resolve(run.scope.repo) : undefined;
  if (repo) scopes.push({ root: repo, files: listFilesUnder(repo), repoRoot: findRepoRoot(repo) });
  return scopes;
}
