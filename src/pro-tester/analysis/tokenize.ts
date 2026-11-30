/**
 * 扫源码文本的公共入口：**行号保持的掩码、说明符、行号**。
 *
 * 实现分两层（各是一件事）：
 *
 * * `scan.ts`：词法扫描核心（注释/字符串/模板/正则的完成状态机）；
 * * 这里：`stripComments` / `stripLiterals` / `codeMask`（掩码）、`specifiersIn`（注释与字面量里的
 *   import 不算真依赖）、`lineStarts` / `lineAt`（O(log n) 行号）、`argsSpan`（括号配平）。
 *
 * 读文件（失败契约与共享缓存）在 `reads.ts`；`imports.ts` 是这一层的统一出口。
 */
import { scanSource, type ScanLanguage, type ScanResult, type Span } from './scan.js';

export type { ScanLanguage, ScanResult, Span } from './scan.js';
export { scanSource };

/** 按文件扩展名识别词法扫描语言族（JS/TS/Java/Kotlin/Swift/PHP 走 c-like，Python/Go/Rust 走各自规则）。 */
export function scanLanguageOf(filePath?: string): ScanLanguage {
  if (!filePath) return 'c-like';
  if (/\.py$/i.test(filePath)) return 'python';
  if (/\.go$/i.test(filePath)) return 'go';
  if (/\.rs$/i.test(filePath)) return 'rust';
  return 'c-like';
}

/** 事实工具是否对该文件扩展名具备完整语法/测试解析能力。 */
export function isFullyParsedLanguage(filePath: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs)$/i.test(filePath);
}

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

/**
 * Python 的 import 形态。**为什么必须在这里**：文件分类层（`fs.ts` 的 `SOURCE_FILE`）早就把
 * `.py` 当源文件、`TEST_PATH` 也早把 `tests/` 当测试目录，但语言层只认 JS/TS 的 `from '...'`——
 * 于是一个 Python 仓库的依赖图是**零条边**：全部源码都被报成"没有任何测试引用过"，
 * 测试清单则是"（没有找到有用例的测试文件）"。两处假象同源（真发现：fate-python）。
 *
 * 与 JS 那三条的差别只有两处：说明符不带引号、`import a, b` 是逗号列表。
 */
const PY_SPECIFIER_PATTERNS = [
  // from a.b import x / from .mod import y / from ..pkg import z
  /^[ \t]*from[ \t]+([.\w]+)[ \t]+import\b/gm,
  // import a.b / import a.b as c / import a, b（逗号与 as 在下面拆开）
  /^[ \t]*import[ \t]+([^\n#]+)/gm,
];

/** 逗号列表 + `as` 别名 → 说明符；`import a.b as c` → `a.b`。 */
function pythonSpecifiers(raw: string): string[] {
  return raw
    .split(',')
    .map((piece) => piece.trim().split(/\s+as\s+/)[0]!.trim())
    .filter((name) => /^[.\w]+$/.test(name));
}

/** Go 的 import 形态：单行 `import "pkg"` 与多行 `import (\n "pkg" \n)`。 */
const GO_IMPORT_SINGLE = /^[ \t]*import[ \t]+(?:[A-Za-z_.]\w*[ \t]+)?"([^"]+)"/gm;
const GO_IMPORT_BLOCK = /^[ \t]*import[ \t]*\(([\s\S]*?)\)/gm;
const GO_QUOTED = /"([^"]+)"/g;

/** Rust 的 `use crate::foo::bar` / `mod foo;` 形态。 */
const RUST_SPECIFIER_PATTERNS = [
  /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?use[ \t]+([A-Za-z_][\w:]*)/gm,
  /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?mod[ \t]+([A-Za-z_]\w*)[ \t]*;/gm,
];

/** 从已完成的单趟词法扫描结果中按语言提取模块说明符（TS/JS 不再跑 Python 正则）。 */
export function specifiersFromScan(scan: ScanResult, lang: ScanLanguage): string[] {
  const { comments, literals } = scan;
  const found = new Set<string>();
  const collect = (pattern: RegExp, python: boolean): void => {
    pattern.lastIndex = 0;
    for (const match of comments.matchAll(pattern)) {
      const index = match.index ?? 0;
      if (insideSpans(literals, index)) continue; // 落在字面量里的匹配不是真 import
      const raw = match[1];
      if (!raw) continue;
      for (const name of python ? pythonSpecifiers(raw) : [raw]) found.add(name);
    }
  };
  if (lang === 'go') {
    collect(GO_IMPORT_SINGLE, false);
    GO_IMPORT_BLOCK.lastIndex = 0;
    for (const block of comments.matchAll(GO_IMPORT_BLOCK)) {
      const blockIndex = block.index ?? 0;
      if (insideSpans(literals, blockIndex)) continue;
      const body = block[1] ?? '';
      for (const q of body.matchAll(GO_QUOTED)) if (q[1]) found.add(q[1]);
    }
    return [...found];
  }
  if (lang === 'rust') {
    for (const pattern of RUST_SPECIFIER_PATTERNS) collect(pattern, false);
    return [...found];
  }
  if (lang === 'python') {
    for (const pattern of PY_SPECIFIER_PATTERNS) collect(pattern, true);
    return [...found];
  }
  for (const pattern of SPECIFIER_PATTERNS) collect(pattern, false);
  return [...found];
}

export function specifiersIn(text: string, filePath?: string): string[] {
  if (filePath) {
    const lang = scanLanguageOf(filePath);
    return specifiersFromScan(scanSource(text, lang), lang);
  }
  const found = new Set<string>([
    ...specifiersFromScan(scanSource(text, 'c-like'), 'c-like'),
    ...specifiersFromScan(scanSource(text, 'python'), 'python'),
  ]);
  return [...found];
}

/** 一处用例：JS/TS `test/it`、Python `def test_*`、Go `func Test*`/`Benchmark*`、Rust `#[test]`/`#[tokio::test]`。 */
const CASE_PATTERNS = [
  /(?<![.\w$])(?:test|it)(?:\.(?:only|skip|todo))?\s*\(/g,
  /^[ \t]*(?:async[ \t]+)?def[ \t]+test[\w$]*\s*\(/gm,
  /^[ \t]*func[ \t]+(?:Test|Benchmark)[\w]*\s*\(/gm,
  /#\[(?:[\w:]+::)?test(?:\([^)]*\))?\]/g,
];

/**
 * 一处断言：JS/TS `assert`/`expect`、Python `self.assert*`/`assert`/`pytest.raises`、
 * Go `t.Error*`/`t.Fatal*`/`require.*`、Rust `assert!` / `assert_eq!` / `assert_ne!`。
 */
const ASSERT_PATTERNS = [
  /(?<![.\w$])(?:assert(?:\.[\w$]+)?|expect)\s*\(/g,
  /(?<![\w$])(?:self|cls)\.assert[\w$]*\s*\(/g,
  /^[ \t]*assert[ \t]+(?!\()/gm,
  /(?<![\w$])pytest\.(?:raises|warns|deprecated_call)\s*\(/g,
  /(?<![\w$])(?:np|numpy)\.testing\.assert[\w$]*\s*\(/g,
  /(?<![\w$])t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(/g,
  /(?<![\w$])(?:assert|require)\.[A-Z][\w]*\s*\(/g,
  /(?<![\w$])(?:debug_)?assert(?:_eq|_ne)?!\s*\(/g,
];

const countOf = (text: string, patterns: RegExp[]): number =>
  patterns.reduce((sum, pattern) => {
    pattern.lastIndex = 0;
    return sum + (text.match(pattern) ?? []).length;
  }, 0);

/** 一份**已剥掉注释与字面量**的源码里有几处用例（`tests.ts` 与探针必须数同一份）。 */
export function countCases(code: string): number {
  return countOf(code, CASE_PATTERNS);
}

/** 一份**已剥掉注释与字面量**的源码里有几处断言。 */
export function countAsserts(code: string): number {
  return countOf(code, ASSERT_PATTERNS);
}

/** 剥掉注释，行号保持（块注释/行注释的换行留在原位，其余字符换成空格）。 */
export function stripComments(text: string, filePath?: string): string {
  return scanSource(text, scanLanguageOf(filePath)).comments;
}

/** 只剥字符串/模板/正则字面量的**内容**（引号/斜杠/注释保留）。一般用 `codeMask`。 */
export function stripLiterals(text: string, filePath?: string): string {
  return scanSource(text, scanLanguageOf(filePath)).contentMasked;
}

/** 注释与字符串/模板/正则字面量内容都被换成空格（行号保持）。 */
export function codeMask(text: string, filePath?: string): string {
  return scanSource(text, scanLanguageOf(filePath)).code;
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
