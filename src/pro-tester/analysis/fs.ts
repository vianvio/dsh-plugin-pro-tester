/**
 * 事实工具用到的文件系统能力。
 *
 * 为什么单独一层：**事实采集是"宿主机械地看代码"，和 git 扫描一样属于 IO**，
 * 但它比 git 更基础（不依赖 git），所以放在它下面，两边共用同一份"该跳过哪些目录"的定义
 * ——跳过清单写两份，迟早会分叉。
 *
 * `SKIP_DIRS` 的家在 `domain/skip-dirs.ts`（真发现 f_6950884d：它原先住在这里，git 层要横穿到
 * 事实层去取一份**与事实无关**的目录名单）。这里转出去，是给事实层内部沿用旧引用。
 */
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { SKIP_DIRS } from '../domain/skip-dirs.js';

export { SKIP_DIRS };

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|php|kt|swift)$/;

export function isSourceFile(path: string): boolean {
  return SOURCE_FILE.test(path);
}

/**
 * 一个路径算不算"测试 / 夹具"：`test/`、`tests/`、`__tests__/`、`spec/` 目录下的文件，
 * 或 `.test.*` / `.spec.*` 后缀。
 *
 * 这份判据只有一处（事实层共用）：测试清单用它筛测试文件，分派热点用它把"生产代码"与
 * "测试/夹具"分开计数——同一个文件在两份事实里必须得到同一个归类。
 */
export const TEST_PATH = /(^|[\\/])(test|tests|__tests__|spec)[\\/]|\.(test|spec)\.[^.]+$/;

export function isTestPath(path: string): boolean {
  return TEST_PATH.test(path);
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
        // 符号链接要解析到**真文件**才算源文件：坏链接（仓库残渣）不是源文件，而且下游按文件读它
        // （`wc`、`readFileSync`）会整批炸——一个坏链接不该让整个范围的事实消失（真事故）。
        try {
          if (statSync(full).isFile()) out.push(full);
        } catch {
          // 坏链接：跳过
        }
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
