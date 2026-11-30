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

export interface ScanResult {
  /** 注释被换成空格（换行保留）后的文本（按需惰性构建）。 */
  readonly comments: string;
  /** 注释 + 字符串/模板/正则字面量内容被换成空格后的文本（按需惰性构建）。 */
  readonly code: string;
  /** 只把字面量内容换成空格（引号/斜杠/注释保留）后的文本（按需惰性构建）。 */
  readonly contentMasked: string;
  /** 完整字面量区间（含引号/斜杠），已排序合并——判断某个匹配是不是落在字面量里。 */
  readonly literals: Span[];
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

/** 词法扫描支持的语言族：决定注释符、多行字符串与原始字面量规则。 */
export type ScanLanguage = 'c-like' | 'python' | 'go' | 'rust';

export function scanSource(text: string, lang: ScanLanguage = 'c-like'): ScanResult {
  const n = text.length;
  const commentSpans: Span[] = [];
  const literalSpans: Span[] = [];
  const literalContent: Span[] = [];
  const templates: number[] = [];
  /** 每个还开着的模板**当前**那段字面量的起点（被 `${…}` 切开后重新开一段）。 */
  const pieces: number[] = [];
  const expressionDepths: number[] = [];
  let braceDepth = 0;

  type Mode = 'code' | 'line' | 'block' | 'single' | 'double' | 'triple-single' | 'triple-double' | 'raw-backtick' | 'rust-raw' | 'template' | 'regex';
  let mode: Mode = 'code';
  let start = 0;
  let content = 0;
  let rustHashes = 0;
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
    if (mode === 'triple-single' || mode === 'triple-double') {
      const q = mode === 'triple-single' ? "'" : '"';
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === q && next === q && text[i + 2] === q) {
        literalSpans.push({ start, end: i + 3 });
        literalContent.push({ start: content, end: i });
        mode = 'code';
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    if (mode === 'raw-backtick') {
      if (ch === '`') {
        literalSpans.push({ start, end: i + 1 });
        literalContent.push({ start: content, end: i });
        mode = 'code';
      }
      i += 1;
      continue;
    }
    if (mode === 'rust-raw') {
      if (ch === '"') {
        let matched = 0;
        while (matched < rustHashes && text[i + 1 + matched] === '#') matched += 1;
        if (matched === rustHashes) {
          literalSpans.push({ start, end: i + 1 + rustHashes });
          literalContent.push({ start: content, end: i });
          mode = 'code';
          i += 1 + rustHashes;
          continue;
        }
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
        templates.pop();
        // 最后那段字面量：当前片段起点 → 收尾反引号（反引号本身也算字面量，与单/双引号的待遇一致）。
        const pieceStart = pieces.pop() ?? start;
        literalSpans.push({ start: pieceStart, end: i + 1 });
        literalContent.push({ start: pieceStart, end: i });
        mode = 'code';
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        // 插值开始：把"到这里为止"的字面量片段封口（`${` 与插值内容都不进字面量）。
        const pieceStart = pieces.pop() ?? start;
        literalSpans.push({ start: pieceStart, end: i });
        literalContent.push({ start: pieceStart, end: i });
        pieces.push(i + 2);
        expressionDepths.push(braceDepth);
        mode = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    // mode === 'code'
    if (lang === 'python') {
      if (ch === '#') {
        mode = 'line';
        start = i;
        i += 1;
        continue;
      }
      if ((ch === '"' || ch === "'") && next === ch && text[i + 2] === ch) {
        mode = ch === "'" ? 'triple-single' : 'triple-double';
        start = i;
        content = i + 3;
        i += 3;
        continue;
      }
      if (ch === "'" || ch === '"') {
        mode = ch === "'" ? 'single' : 'double';
        start = i;
        content = i + 1;
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }

    if (lang === 'c-like' && ch === '}') {
      if (expressionDepths.length && braceDepth === expressionDepths[expressionDepths.length - 1]) {
        expressionDepths.pop();
        mode = 'template';
        // 插值结束：这个模板的下一个字面量片段从 `}` 之后开始（`}` 自己留着不掩）。
        pieces[pieces.length - 1] = i + 1;
      } else {
        braceDepth -= 1;
      }
      i += 1;
      continue;
    }
    if (lang === 'c-like' && ch === '{') {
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
    if (lang === 'rust' && ch === 'r') {
      let hashes = 0;
      while (text[i + 1 + hashes] === '#') hashes += 1;
      if (text[i + 1 + hashes] === '"') {
        mode = 'rust-raw';
        rustHashes = hashes;
        start = i;
        content = i + 2 + hashes;
        i = content;
        continue;
      }
    }
    if (ch === '"' || (ch === "'" && (lang !== 'rust' || (next !== undefined && (text[i + 2] === "'" || (next === '\\' && text[i + 3] === "'")))))) {
      mode = ch === "'" ? 'single' : 'double';
      start = i;
      content = i + 1;
      i += 1;
      continue;
    }
    if (ch === '`') {
      if (lang === 'go') {
        mode = 'raw-backtick';
        start = i;
        content = i + 1;
        i += 1;
        continue;
      }
      if (lang === 'c-like') {
        templates.push(i);
        pieces.push(i);
        start = i;
        mode = 'template';
        i += 1;
        continue;
      }
    }
    if (lang === 'c-like' && ch === '/' && regexCanStart(text.slice(Math.max(0, i - 40), i))) {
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
  else if (mode === 'single' || mode === 'double' || mode === 'regex' || mode === 'triple-single' || mode === 'triple-double' || mode === 'raw-backtick' || mode === 'rust-raw') {
    literalSpans.push({ start, end: n });
    literalContent.push({ start: content, end: n });
  } else if (mode === 'template') {
    // 未闭合的模板：还开着的每个模板各自从"当前片段起点"延到文件末尾。
    for (const pieceStart of pieces) {
      literalSpans.push({ start: pieceStart, end: n });
      literalContent.push({ start: pieceStart, end: n });
    }
  }

  const mergedLiterals = mergeSpans(literalSpans);
  let commentsCache: string | undefined;
  let codeCache: string | undefined;
  let contentCache: string | undefined;
  return {
    get comments(): string {
      return (commentsCache ??= maskRanges(text, commentSpans));
    },
    get code(): string {
      return (codeCache ??= maskRanges(text, [...commentSpans, ...literalContent]));
    },
    get contentMasked(): string {
      return (contentCache ??= maskRanges(text, literalContent));
    },
    literals: mergedLiterals,
  };
}

