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
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { SKIP_DIRS } from '../domain/skip-dirs.js';
import { createGitIgnoreChecker, type GitIgnoreChecker } from './gitignore.js';
import { loadRepoConfig } from './repo-config.js';

export { SKIP_DIRS };

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|php|kt|swift)$/;

/**
 * 这条路径是不是一个**文件**（不是目录、不是符号链接指向的空）。
 *
 * 范围里可能出现目录：`git status` 对"整个目录都是新文件"只给一行 `?? skills/`，而
 * `git show --name-only` 从不给目录。不判这一下，目录会被当成一个"该读的文件"喂进事实层
 * （读出来是 EISDIR，或者被静默跳过后显示"这次范围没有文件"）。真发现。
 */
export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** 这条路径是不是一个目录（不存在时给 false，不是抛）。 */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function isSourceFile(path: string): boolean {
  return SOURCE_FILE.test(path);
}

/**
 * 测试文件名正则（唯一权威定义，与 `tokenize.ts` 同步覆盖 JS/TS/Go/Python）。
 */
export const TEST_FILE_NAME_RE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|_test\.go|^test_.*\.py|_test\.py)$/i;

/**
 * 一个路径算不算"测试 / 夹具"：`test/`、`tests/`、`__tests__/`、`spec/` 目录下的文件，
 * 或多语言测试文件名（`.test.*` / `.spec.*` / `*_test.go` / `test_*.py` / `*_test.py`）。
 */
export const TEST_PATH = /(^|[\\/])(test|tests|__tests__|spec)[\\/]|(?:\.(?:test|spec)\.[^.\\/]+|_test\.go|(^|[\\/])test_[^\\/]*\.py|_test\.py)$/i;

export function isTestPath(path: string): boolean {
  return TEST_PATH.test(path);
}

/**
 * 单个文件的**体量上限**：超过它的文件不进范围、也不读。
 *
 * 为什么要有：读盘是**整份读进内存**的，而宿主进程反复 V8 堆 OOM（2026-10-14，35 秒灌满 3.85 GB）
 * 就是几个几百 MB 的数据文件被整份读进来——**一个文件就能顶掉整个堆**。
 *
 * 为什么是 20 MB：pro-tester 测的是**代码**，代码文件不会到这个量级（再大的单文件源码也就几十上百 KB）。
 * **刻意不做成可配置**：它是判据，不是偏好。
 */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/**
 * 这个文件的体量是不是超过了上限。读不到、不存在、不是常规文件一律给 `false`
 * ——"读不了"由各调用方按自己的语义判（`reads.ts` 会给出显式原因），这里只回答"是不是太大"。
 */
export function isOversized(file: string): boolean {
  try {
    const stat = statSync(file);
    return stat.isFile() && stat.size > MAX_FILE_BYTES;
  } catch {
    return false;
  }
}

/** 常见二进制资源/字体/媒体/压缩包/数据库/编译产物后缀（不作为文本源码扫描）。 */
const BINARY_EXT =
  /\.(?:png|jpe?g|gif|webp|bmp|ico|icns|avif|tiff?|psd|heic|heif|mp3|wav|flac|ogg|m4a|aac|mp4|mov|avi|mkv|webm|ttf|otf|woff2?|eot|zip|tar|gz|tgz|bz2|xz|7z|rar|zst|pdf|docx?|xlsx?|pptx?|wasm|exe|dll|so|dylib|a|o|obj|pyc|pyo|class|jar|war|ear|bin|dat|db|sqlite3?|parquet|feather|arrow|npy|npz|pt|pth|onnx|safetensors|pb)$/i;

/** 二进制内容嗅探上限（8 KiB，与 git / ripgrep 判据一致）：只读开头一小段判断是否含 `0x00`。 */
const BINARY_PROBE_BYTES = 8192;

export function isBinaryPath(path: string): boolean {
  return BINARY_EXT.test(path);
}

/** 缓冲区前 `limit` 字节内含 NUL (`0x00`) 即判为二进制（或 UTF-16 等非 UTF-8 文本）。 */
export function isBinaryBuffer(buf: Uint8Array, limit = buf.length): boolean {
  const end = Math.min(buf.length, limit);
  if (end <= 0) return false;
  return Buffer.from(buf.buffer, buf.byteOffset, end).indexOf(0) !== -1;
}

/**
 * 这个文件是不是二进制文件（不应进入文本源码分析作用域）。
 *
 * 先按已知二进制后缀快速命中（零磁盘 IO）；其余文件只嗅探前 8 KiB 是否含 `0x00`。
 * 读不到、不存在、不是常规文件一律给 `false`（与 `isOversized` 同一语义，由调用方按各自判据处理）。
 */
export function isBinaryFile(file: string): boolean {
  if (isBinaryPath(file)) return true;
  let fd: number | undefined;
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size === 0) return false;
    fd = openSync(file, 'r');
    const probe = Buffer.allocUnsafe(Math.min(stat.size, BINARY_PROBE_BYTES));
    const read = readSync(fd, probe, 0, probe.length, 0);
    return isBinaryBuffer(probe, read);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

/**
 * 一个目录下的**所有**文件（有界；跳过 SKIP_DIRS 与隐藏目录）——范围用这一份。
 *
 * 与 `listFilesUnder` 的差别只有一条：**不按"是不是源文件"筛**。范围说的是"这次改了什么"，
 * 而一次改动可以是 `search.sh`、`Dockerfile`、`x.json`：只列出源文件的范围会漏掉它们
 * （真发现：目录展开只报出 .ts/.js，报告里的"改动文件"跟着少一半）。事实层要读的是源文件，
 * 它自己按 `isSourceFile` 筛。
 */
export function listAllFilesUnder(dir: string, limit = 2000, checker?: GitIgnoreChecker): string[] {
  return listUnder(dir, limit, () => true, checker);
}

/** 一个目录下的源文件（有界；跳过 SKIP_DIRS、隐藏目录与 `.gitignore` 忽略项）。事实工具不该把整块盘读干。 */
export function listFilesUnder(dir: string, limit = 2000, checker?: GitIgnoreChecker): string[] {
  return listUnder(dir, limit, isSourceFile, checker);
}

function listUnder(dir: string, limit: number, keep: (path: string) => boolean, checker?: GitIgnoreChecker): string[] {
  const ignore = checker ?? createGitIgnoreChecker(dir);
  const absDir = resolve(dir);
  if (ignore.isIgnoredDir(absDir) || ignore.isIgnored(absDir)) return [];
  const extraIgnoreDirs = new Set(loadRepoConfig(findRepoRoot(absDir)).config.ignoreDirs ?? []);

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
        if (!SKIP_DIRS.has(entry.name) && !extraIgnoreDirs.has(entry.name) && !ignore.isIgnoredDir(full)) walk(full);
      } else if (keep(entry.name)) {
        // 符号链接要解析到**真文件**才算源文件：坏链接（仓库残渣）不是源文件，而且下游按文件读它
        // （`wc`、`readFileSync`）会整批炸——一个坏链接不该让整个范围的事实消失（真事故）。
        //
        // 体量也在这里一起判：`stat` 本来就要做，**顺带**把超限的文件挡在范围外，零额外开销。
        try {
          const stat = statSync(full);
          if (stat.isFile() && stat.size <= MAX_FILE_BYTES) out.push(full);
        } catch {
          // 坏链接：跳过
        }
      }
    }
  };
  walk(absDir);
  return ignore.filterPaths(out).kept;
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
