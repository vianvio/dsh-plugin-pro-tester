/**
 * 扫源码文本的公共入口：**行号保持的掩码、说明符、行号**。
 *
 * 实现分两层（都在仓库的 260 行预算内）：
 *
 * * `scan.ts`：词法扫描核心（注释/字符串/模板/正则的完成状态机）；
 * * 这里：`stripComments` / `stripLiterals` / `codeMask`（掩码）、`specifiersIn`（注释与字面量里的
 *   import 不算真依赖）、`lineStarts` / `lineAt`（O(log n) 行号）、`argsSpan`（括号配平）。
 *
 * 读文件（失败契约与共享缓存）在 `reads.ts`；`imports.ts` 是这一层的统一出口。
 */
import { scanSource, type Span } from './scan.js';

export type { Span } from './scan.js';

/** 二分：`index` 是否落在某个（已排序合并的）区间里。 */
function insideSpans(spans: Span[], index: number): boolean {
  let low = 0;
  let high = spans.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const span = spans[mid]!;
    if (index < span.start) high = mid - 1;
    else if (index >= span.end) low = mid + 1;
    else return true;
  }
  return false;
}

/** 一份文件里所有的模块说明符；注释里、字符串/模板/正则里的"import"不算。 */
const SPECIFIER_PATTERNS = [
  /\b(?:import|export)\s+(?:type\s+)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

export function specifiersIn(text: string): string[] {
  const { comments, literals } = scanSource(text);
  const found = new Set<string>();
  for (const pattern of SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of comments.matchAll(pattern)) {
      const index = match.index ?? 0;
      if (insideSpans(literals, index)) continue; // 落在字面量里的匹配不是真 import
      if (match[1]) found.add(match[1]);
    }
  }
  return [...found];
}

/** 剥掉注释，行号保持（块注释/行注释的换行留在原位，其余字符换成空格）。 */
export function stripComments(text: string): string {
  return scanSource(text).comments;
}

/** 只剥字符串/模板/正则字面量的**内容**（引号/斜杠/注释保留）。一般用 `codeMask`。 */
export function stripLiterals(text: string): string {
  return scanSource(text).contentMasked;
}

/** 注释与字符串/模板/正则字面量内容都被换成空格（行号保持）。 */
export function codeMask(text: string): string {
  return scanSource(text).code;
}

/**
 * 行首偏移表 + 二分查找：把 `text.slice(0, index).split('\n').length` 的 O(前缀) 换成
 * O(1) 建表 / O(log 行数) 查询。真事故：单文件 16000 个命中时逐命中切片算行号是 4.39 秒。
 */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) if (text[index] === '\n') starts.push(index + 1);
  return starts;
}

/** 第 `index` 个字符所在的行号（1 起）。`starts` 必须是 `lineStarts(text)` 的产物。 */
export function lineAt(starts: number[], index: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= index) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/**
 * 括号内区间：给 `(` 的下标，配平到它的 `)`（在掩码文本上跑，串里的括号已被换成空格，
 * `console.log(')')` 不会配错）。找不到闭合括号就返回一小段窗口（有界，不吞全文件）。
 */
export function argsSpan(code: string, openIndex: number): Span {
  let depth = 0;
  for (let index = openIndex; index < code.length; index += 1) {
    const char = code[index]!;
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return { start: openIndex + 1, end: index };
    }
  }
  return { start: openIndex + 1, end: Math.min(code.length, openIndex + 200) };
}
