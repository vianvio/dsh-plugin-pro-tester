/**
 * 「可删减」的**形状判据**：导出符号的引用面、运行期可达性、自成一圈的簇、单实现者的抽象。
 *
 * 全是机械可查的量（谁引用谁、引用几次、从入口走不走得到），**不出结论**：
 * "没人引用"不等于"可以删"，"只有一个实现者"不等于"过度抽象"——判断归策略 skill 与探针，
 * 而"能不能删"的最终证明是**真删掉再跑一遍全量测试**（skill 里写着怎么跑）。
 *
 * 为什么单独一层：这些判据要用 `SourceAccess` 的同一份读（剥注释、剥字面量、依赖解析都只有一份实现），
 * 而"哪些文件算入口"另有 `analysis/entries.ts`。事实提供方（`facts/deletable.ts`）只负责渲染。
 *
 * 边界（事实原文也要说）：
 * * 引用计数只数**源码标识符**——字符串、注释、配置、文档里的名字不算。动态引用要靠
 *   `deletion.ts` 的 `mentionsIn` 那份"名字在别处出现过"的清单去查，不能靠计数结论；
 * * 可达性只沿**相对 import 边**走——按名字加载、`require(variable)`、shell 互调都不在图里。
 */
import type { SourceAccess } from './imports.js';

/** 一个顶层导出符号。 */
export interface ExportedSymbol {
  name: string;
  /** 声明所在行（1 起）。 */
  line: number;
  /** `function` / `class` / `const` / `interface` / `type` / `enum` / `re-export`。 */
  kind: string;
}

/** 符号在一份文件里的出现情况（`line` 是第一次出现的行）。 */
export interface SymbolHit {
  file: string;
  count: number;
  line: number;
}

/** 这些形状的顶层导出都要看得见——漏一种，某一类"没人用的导出"就整批不出现在事实里。 */
const EXPORT_PATTERNS: [RegExp, string][] = [
  [/^export\s+abstract\s+class\s+([A-Za-z_$][\w$]*)/gm, 'class'],
  [/^export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm, 'function'],
  [/^export\s+class\s+([A-Za-z_$][\w$]*)/gm, 'class'],
  [/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm, 'const'],
  [/^export\s+interface\s+([A-Za-z_$][\w$]*)/gm, 'interface'],
  [/^export\s+type\s+([A-Za-z_$][\w$]*)/gm, 'type'],
  [/^export\s+enum\s+([A-Za-z_$][\w$]*)/gm, 'enum'],
];

/** 一份文件里导出了哪些顶层符号（`export default` 不算——它没有名字）。 */
export function exportedSymbols(source: SourceAccess, file: string): ExportedSymbol[] {
  const code = source.code(file);
  const found = new Map<string, ExportedSymbol>();
  for (const [pattern, kind] of EXPORT_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of code.matchAll(pattern)) {
      const name = match[1]!;
      if (found.has(name)) continue;
      found.set(name, { name, kind, line: source.lineOf(file, match.index ?? 0) });
    }
  }
  // `export { a, b as c }`：导出名是 as 后面的那个（重命名导出）。
  for (const match of code.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const piece of match[1]!.split(',')) {
      const name = piece.trim().split(/\s+as\s+/).pop()?.trim() ?? '';
      if (!/^[A-Za-z_$][\w$]*$/.test(name) || found.has(name)) continue;
      found.set(name, { name, kind: 're-export', line: source.lineOf(file, match.index ?? 0) });
    }
  }
  return [...found.values()].sort((left, right) => left.line - right.line);
}

/**
 * 这些名字在哪些文件里出现过、各自几次（**只在代码上数**：注释与字符串内容早被掩掉）。
 *
 * 一次扫全仓、只统计给进来的名字（`names` 通常是范围内所有导出符号）：逐符号跑正则会是
 * 符号数 × 文件数 次全文件扫描，这里每个文件只扫一遍。
 */
export function referenceIndex(files: readonly string[], source: SourceAccess, names: ReadonlySet<string>): Map<string, SymbolHit[]> {
  const index = new Map<string, SymbolHit[]>();
  if (!names.size) return index;
  for (const file of files) {
    for (const match of source.code(file).matchAll(/[A-Za-z_$][\w$]*/g)) {
      const name = match[0]!;
      if (!names.has(name)) continue;
      const hits = index.get(name) ?? [];
      const last = hits[hits.length - 1];
      if (last && last.file === file) last.count += 1;
      else hits.push({ file, count: 1, line: source.lineOf(file, match.index ?? 0) });
      index.set(name, hits);
    }
  }
  return index;
}

/** 从这些入口出发、沿相对 import 边能走到的全部文件（含入口自身）。 */
export function reachableFrom(entries: readonly string[], source: SourceAccess): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file) || !file) continue;
    seen.add(file);
    queue.push(...source.relativeDeps(file));
  }
  return seen;
}

/**
 * 给定的这堆文件之间**互相 import 的连通块**（无向）。
 *
 * 用它回答"这批走不到的文件是不是**自成一圈**"：一个簇里 3 个文件互相引用、外面没有任何入边，
 * 就是那类"看起来像个子系统、其实谁也到不了"的代码；单个文件自成一簇的则是纯孤立文件。
 * 返回按文件数从多到少排序，簇内按路径排序。
 */
export function componentsOf(files: readonly string[], source: SourceAccess): string[][] {
  const wanted = new Set(files);
  const parent = new Map<string, string>();
  const find = (node: string): string => {
    let current = node;
    while (parent.get(current) !== current) current = parent.get(current)!;
    return current;
  };
  const union = (left: string, right: string): void => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(a, b);
  };
  for (const file of files) parent.set(file, file);
  for (const file of files) for (const dep of source.relativeDeps(file)) if (wanted.has(dep)) union(file, dep);

  const groups = new Map<string, string[]>();
  for (const file of files) {
    const root = find(file);
    groups.set(root, [...(groups.get(root) ?? []), file]);
  }
  return [...groups.values()].map((group) => group.sort()).sort((left, right) => right.length - left.length || left[0]!.localeCompare(right[0]!));
}

/**
 * 名字**在原文本里**出现过的地方（含字符串、注释、配置、文档、脚本）。
 *
 * 这是"引用计数的反面"：计数说"没人用"，而名字出现在 `package.json`、文档或某段字符串里，
 * 就说明存在静态图外的引用可能——拿它当"可以删"之前必须先看这几处。
 */
export function mentionsIn(files: readonly string[], source: SourceAccess, name: string, perFile = 3): string[] {
  if (!/^[\w$.-]+$/.test(name)) return [];
  const pattern = new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`, 'g');
  const hits: string[] = [];
  for (const file of files) {
    const text = source.read(file);
    if (!text.ok) continue;
    const lines: number[] = [];
    for (const match of text.text.matchAll(pattern)) {
      lines.push(source.lineOf(file, match.index ?? 0));
      if (lines.length >= perFile) break;
    }
    if (lines.length) hits.push(`${file}\u0000${lines.join(',')}`);
  }
  return hits;
}

/** `implements X` / `extends X` 出现在哪些文件（抽象"有几个实现者"的客观依据）。 */
export function implementorsOf(files: readonly string[], source: SourceAccess, names: ReadonlySet<string>): Map<string, SymbolHit[]> {
  const out = new Map<string, SymbolHit[]>();
  for (const file of files) {
    const code = source.code(file);
    for (const match of code.matchAll(/(?:implements|extends)\s+([A-Za-z_$][\w$]*)/g)) {
      const name = match[1]!;
      if (!names.has(name)) continue;
      const hits = out.get(name) ?? [];
      const last = hits[hits.length - 1];
      if (last && last.file === file) last.count += 1;
      else hits.push({ file, count: 1, line: source.lineOf(file, match.index ?? 0) });
      out.set(name, hits);
    }
  }
  return out;
}
