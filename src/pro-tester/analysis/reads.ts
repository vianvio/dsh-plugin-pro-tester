/**
 * 读源码：**失败要如实说，而且一次采集里只读一次盘**。
 *
 * 两条纪律：
 *
 * * 读不了的语义是显式的 `{ ok: false, reason }`——绝不把"读不了"压成空串（从前
 *   `readText` 返回 `''`，于是读不动的文件在 logs/size 里静默消失、被记成"0 个声明"，
 *   而 duplicates 的私有副本返回 `null`、直接跳过：同一个坏文件三家事实三种下场）；
 * * 一次采集共享一个 `SourceAccess`：每个文件只读一次，原文/剥注释/剥字面量/说明符/相对依赖/
 *   行首表各自只算一次，`resolveModule` 的 `existsSync` 也缓存（一次默认分派有多个方向、
 *   6 次 `collectFacts`，实测 133 个文件被读 1486 次）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MAX_FILE_BYTES, isOversized } from './fs.js';
import { codeMask, lineAt, lineStarts, specifiersIn, stripComments } from './tokenize.js';

/** 读一份文件的结果：读不到时**必须**带原因，不许压成空串。 */
export type ReadResult = { ok: true; text: string } | { ok: false; reason: string };

/** 读不到的文件（事实输出里要如实列出来）。 */
export interface Unreadable {
  file: string;
  reason: string;
}

/**
 * 读一份文件；读不了的语义是显式的 `{ ok: false, reason }`。
 *
 * **体量闸在读之前**（判据见 `fs.ts` 的 `MAX_FILE_BYTES`）：`readFileSync` 一执行，那份内容就已经在堆上了，
 * 读完再丢来不及。走查已经把超限文件挡在范围外，这里是**第二道**，兜住按路径直接传进来的调用方。
 */
export function readSource(file: string): ReadResult {
  try {
    if (isOversized(file)) {
      return { ok: false, reason: `文件超过 ${MAX_FILE_BYTES / 1048576}MB：不进范围、也不读` };
    }
    return { ok: true, text: readFileSync(file, 'utf8') };
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : String(error);
    return { ok: false, reason };
  }
}

/**
 * 读一份文件；读不了当空。
 *
 * @deprecated 只留给还没迁过来的调用方。事实提供方一律用 `readSource` / `SourceAccess`——
 * "读不了"与"文件是空的"压成同一个值，会让一个读不动的文件在所有事实里静默消失。
 */
export function readText(file: string): string {
  const source = readSource(file);
  return source.ok ? source.text : '';
}

/**
 * 相对说明符 → 磁盘上的文件（`.js` 说明符指向 `.ts`/`.tsx` 是这套代码的常态）；非相对返回 null。
 *
 * `.py` 走 `resolvePythonModule`：Python 的绝对 import（`import a.b`）**没有** `./` 前缀，
 * 但它是真依赖 —— 按 JS 那条规则判会全部返回 null，于是一个 Python 仓库的依赖图是零条边。
 */
export function resolveModule(fromFile: string, specifier: string): string | null {
  if (fromFile.endsWith('.py')) return resolvePythonModule(fromFile, specifier);
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/** 从 `dir` 逐级向上到项目根（含 `dir` 自身）。项目根按 `.git` 认；找不到就给全路径。 */
function ancestorsWithinProject(dir: string): string[] {
  const out: string[] = [];
  let current = dir;
  for (;;) {
    out.push(current);
    if (existsSync(join(current, '.git'))) return out;
    const parent = dirname(current);
    if (parent === current) return out;
    current = parent;
  }
}

/**
 * Python 说明符 → 磁盘文件。
 *
 * * `from .mod import y` / `from . import y` → 当前包目录（Python 的点是**包**层级，不是路径）；
 * * `import a.b` / `from a.b import c` → 逐级向上找 `a/b.py` 或 `a/b/__init__.py`
 *   （`sys.path` 含项目根，与 npm 的 node_modules 查找同形）。
 *
 * 向上只走到项目根为止，不许一路摸到 `/`：那既慢，也可能撞上系统里同名的包。
 */
function resolvePythonModule(fromFile: string, specifier: string): string | null {
  const relative = specifier.startsWith('.');
  const parts = specifier.replace(/^\.+/, '').split('.').filter(Boolean);
  const bases = relative ? [dirname(fromFile)] : ancestorsWithinProject(dirname(fromFile));
  for (const base of bases) {
    const stem = parts.length ? join(base, ...parts) : base;
    for (const candidate of [`${stem}.py`, join(stem, '__init__.py')]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** 一份文件里所有**落在磁盘上**的相对依赖。 */
export function relativeDepsOf(file: string): string[] {
  return specifiersIn(readText(file))
    .map((specifier) => resolveModule(file, specifier))
    .filter((target): target is string => target !== null);
}

/** 一次采集内共享的源码读取（见文件头）。 */
export interface SourceAccess {
  read(file: string): ReadResult;
  /** 原文；读不了返回空串——**只给确实把空当空的调用方**，发现读不了就该用 `read`。 */
  text(file: string): string;
  /** 剥注释后的文本（缓存）。 */
  comments(file: string): string;
  /** 注释与字面量都剥掉后的文本（缓存）。 */
  code(file: string): string;
  /** 一份文件的模块说明符（缓存；剥注释 + 字面量意识）。 */
  specifiers(file: string): string[];
  /** 一份文件落在磁盘上的相对依赖（缓存）。 */
  relativeDeps(file: string): string[];
  /** 相对说明符 → 磁盘文件（缓存：同一 (from, specifier) 不重复 existsSync）。 */
  resolve(file: string, specifier: string): string | null;
  /** 行首偏移表（缓存）。 */
  lineStarts(file: string): number[];
  /** 命中位置的行号（缓存行首表 + 二分）。 */
  lineOf(file: string, index: number): number;
  /** 所有读不动的文件（成功过一次就不再列）。 */
  unreadable(): Unreadable[];
  /** 只列这次尝试过的、这些文件里读不动的那些。 */
  unreadableOf(files: readonly string[]): Unreadable[];
}

/** 建一个共享的源码读取（传进 `collectFacts` / `provider.collect`）。 */
export function createSourceAccess(): SourceAccess {
  const reads = new Map<string, ReadResult>();
  const commentCache = new Map<string, string>();
  const codeCache = new Map<string, string>();
  const specifierCache = new Map<string, string[]>();
  const depCache = new Map<string, string[]>();
  const resolveCache = new Map<string, string | null>();
  const lineCache = new Map<string, number[]>();
  const failures = new Map<string, string>();

  const read = (file: string): ReadResult => {
    const known = reads.get(file);
    if (known) return known;
    const result = readSource(file);
    reads.set(file, result);
    if (!result.ok) failures.set(file, result.reason);
    return result;
  };
  const text = (file: string): string => {
    const result = read(file);
    return result.ok ? result.text : '';
  };
  const comments = (file: string): string => {
    const known = commentCache.get(file);
    if (known !== undefined) return known;
    const result = stripComments(text(file));
    commentCache.set(file, result);
    return result;
  };
  const code = (file: string): string => {
    const known = codeCache.get(file);
    if (known !== undefined) return known;
    const result = codeMask(text(file));
    codeCache.set(file, result);
    return result;
  };
  const specifiers = (file: string): string[] => {
    const known = specifierCache.get(file);
    if (known !== undefined) return known;
    const result = specifiersIn(text(file));
    specifierCache.set(file, result);
    return result;
  };
  const resolveSpecifier = (file: string, specifier: string): string | null => {
    const key = `${file}\u0000${specifier}`;
    const known = resolveCache.get(key);
    if (known !== undefined) return known;
    const result = resolveModule(file, specifier);
    resolveCache.set(key, result);
    return result;
  };
  const relativeDeps = (file: string): string[] => {
    const known = depCache.get(file);
    if (known !== undefined) return known;
    const result = specifiers(file)
      .map((specifier) => resolveSpecifier(file, specifier))
      .filter((target): target is string => target !== null);
    depCache.set(file, result);
    return result;
  };
  const startsFor = (file: string): number[] => {
    const known = lineCache.get(file);
    if (known !== undefined) return known;
    const result = lineStarts(text(file));
    lineCache.set(file, result);
    return result;
  };

  return {
    read,
    text,
    comments,
    code,
    specifiers,
    relativeDeps,
    resolve: resolveSpecifier,
    lineStarts: startsFor,
    lineOf: (file, index) => lineAt(startsFor(file), index),
    unreadable: () => [...failures.entries()].map(([file, reason]) => ({ file, reason })),
    unreadableOf: (files) => {
      const wanted = new Set(files);
      return [...failures.entries()].filter(([file]) => wanted.has(file)).map(([file, reason]) => ({ file, reason }));
    },
  };
}
