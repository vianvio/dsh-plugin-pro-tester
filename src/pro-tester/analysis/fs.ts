/**
 * 事实工具用到的文件系统能力。
 *
 * 为什么单独一层：**事实采集是"宿主机械地看代码"，和 git 扫描一样属于 IO**，
 * 但它比 git 更基础（不依赖 git），所以放在它下面，两边共用同一份"该跳过哪些目录"的定义
 * ——跳过清单写两份，迟早会分叉。
 */
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** 往下找源文件时要跳过的目录（构建产物、依赖、缓存）。 */
export const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'lib', 'coverage', '.git', '.venv', 'venv', '__pycache__']);

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|php|kt|swift)$/;

export function isSourceFile(path: string): boolean {
  return SOURCE_FILE.test(path);
}

/** 一个目录下的源文件（有界；跳过 SKIP_DIRS 与隐藏目录）。事实工具不该把整块盘读干。 */
export function listFilesUnder(dir: string, limit = 2000): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    if (out.length >= limit) return;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= limit) return;
      if (entry.name.startsWith('.')) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (isSourceFile(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out;
}

/** 展示用路径：范围内的用相对路径（命令可复算），范围外用绝对路径。 */
export function showPath(root: string, file: string): string {
  const rel = relative(root, file);
  return rel.startsWith('..') ? file : rel;
}

/**
 * 仓库根：从 `start` 往上找第一个带 `.git` 或 `package.json` 的目录。
 *
 * 事实工具（比如"测试清单"）需要看仓库而不只是范围——范围可能是 `src/`。
 */
export function findRepoRoot(start: string): string {
  let current = resolve(start);
  for (let depth = 0; depth < 12; depth += 1) {
    for (const marker of ['.git', 'package.json']) {
      try {
        statSync(join(current, marker));
        return current;
      } catch {
        // 继续往上
      }
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return resolve(start);
}
