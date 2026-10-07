/**
 * 源码文本的词法近似扫描：**注释与字符串/模板/正则字面量不许被当代码扫描**，行号不许漂。
 *
 * 覆盖：行注释、块注释、单/双引号字符串（含转义）、模板字面量（含 `${…}` 表达式与嵌套模板）、
 * 正则字面量（用"前一个有效字符/关键字"判断，`</div>` 这种 JSX 收尾不会误判成正则）。
 * 产生的三份掩码长度不变、换行留在原位——这些扫描的产物是"文件:行"的证据，行号漂了证据就是假的。
 *
 * 单/双引号字符串里的换行视为未闭合（比如 JSX 文本里的撇号），只掩掉本行、不吞后面的代码。
 * 公共入口在 `tokenize.ts`（`codeMask` / `specifiersIn` / `lineAt`…），这里只放扫描核心。
 */

/** 文本里的一段区间 `[start, end)`。 */
export interface Span {
  start: number;
  end: number;
}

interface ScanResult {
  /** 注释被换成空格（换行保留）后的文本。 */
  comments: string;
  /** 注释 + 字符串/模板/正则字面量的内容都被换成空格后的文本。 */
  code: string;
  /** 只把字面量**内容**换成空格（引号/斜杠/注释保留）后的文本。 */
  contentMasked: string;
  /** 完整字面量区间（含引号/斜杠），已排序合并——判断某个匹配是不是落在字面量里。 */
  literals: Span[];
}

const REGEX_KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'case', 'do', 'else', 'yield', 'await', 'throw']);

/** 能不能在 `/` 这里开始一个正则（而不是除号）：看它前面那个有效字符/关键字。 */
function regexCanStart(before: string): boolean {
  const trimmed = before.replace(/\s+$/, '');
  const prev = trimmed.slice(-1);
  if (!prev) return true;
  if ('([{,;:=!&|?+-*%~^'.includes(prev)) return true;
  const word = /([A-Za-z_$][\w$]*)\s*$/.exec(before)?.[1] ?? '';
  return REGEX_KEYWORDS.has(word);
}

function mergeSpans(spans: Span[]): Span[] {
  if (spans.length < 2) return spans;
  const sorted = [...spans].sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: Span[] = [sorted[0]!];
  for (const span of sorted.slice(1)) {
    const last = merged[merged.length - 1]!;
    if (span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}

/** 把区间换成空格；换行保留（行号不许漂）。 */
function maskRanges(text: string, spans: Span[]): string {
  const merged = mergeSpans(spans);
  if (!merged.length) return text;
  const parts: string[] = [];
  let cursor = 0;
  for (const span of merged) {
    if (span.start > cursor) parts.push(text.slice(cursor, span.start));
    parts.push(text.slice(span.start, span.end).replace(/[^\n]/g, ' '));
    cursor = span.end;
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}

export function scanSource(text: string): ScanResult {
  const n = text.length;
  const commentSpans: Span[] = [];
  const literalSpans: Span[] = [];
  const literalContent: Span[] = [];
  const templates: number[] = [];
  const expressionDepths: number[] = [];
  let braceDepth = 0;

  type Mode = 'code' | 'line' | 'block' | 'single' | 'double' | 'template' | 'regex';
  let mode: Mode = 'code';
  let start = 0;
  let content = 0;
  let inClass = false;
  let i = 0;

  while (i < n) {
    const ch = text[i]!;
    const next = text[i + 1];

    if (mode === 'line') {
      if (ch === '\n') {
        commentSpans.push({ start, end: i });
        mode = 'code';
      }
      i += 1;
      continue;
    }
    if (mode === 'block') {
      if (ch === '*' && next === '/') {
        commentSpans.push({ start, end: i + 2 });
        mode = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (mode === 'single' || mode === 'double') {
      const quote = mode === 'single' ? "'" : '"';
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote || ch === '\n') {
        literalSpans.push({ start, end: ch === quote ? i + 1 : i });
        literalContent.push({ start: content, end: i });
        mode = 'code';
      }
      i += 1;
      continue;
    }
    if (mode === 'regex') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if ((ch === '/' && !inClass) || ch === '\n') {
        literalSpans.push({ start, end: ch === '/' ? i + 1 : i });
        literalContent.push({ start: content, end: i });
        mode = 'code';
      }
      i += 1;
      continue;
    }
    if (mode === 'template') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        const templateStart = templates.pop() ?? start;
        literalSpans.push({ start: templateStart, end: i + 1 });
        literalContent.push({ start: templateStart + 1, end: i });
        mode = 'code';
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        expressionDepths.push(braceDepth);
        mode = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    // mode === 'code'
    if (ch === '}') {
      if (expressionDepths.length && braceDepth === expressionDepths[expressionDepths.length - 1]) {
        expressionDepths.pop();
        mode = 'template';
      } else {
        braceDepth -= 1;
      }
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      mode = 'line';
      start = i;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      mode = 'block';
      start = i;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      mode = ch === "'" ? 'single' : 'double';
      start = i;
      content = i + 1;
      i += 1;
      continue;
    }
    if (ch === '`') {
      templates.push(i);
      start = i;
      content = i + 1;
      mode = 'template';
      i += 1;
      continue;
    }
    if (ch === '/' && regexCanStart(text.slice(Math.max(0, i - 40), i))) {
      mode = 'regex';
      start = i;
      content = i + 1;
      inClass = false;
      i += 1;
      continue;
    }
    i += 1;
  }

  if (mode === 'line' || mode === 'block') commentSpans.push({ start, end: n });
  else if (mode === 'single' || mode === 'double' || mode === 'regex') {
    literalSpans.push({ start, end: n });
    literalContent.push({ start: content, end: n });
  } else if (mode === 'template') {
    for (const templateStart of templates) {
      literalSpans.push({ start: templateStart, end: n });
      literalContent.push({ start: templateStart + 1, end: n });
    }
  }

  return {
    comments: maskRanges(text, commentSpans),
    code: maskRanges(text, [...commentSpans, ...literalContent]),
    contentMasked: maskRanges(text, literalContent),
    literals: mergeSpans(literalSpans),
  };
}

