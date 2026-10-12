/**
 * 「残留痕迹」的形状判据：标记、被注释掉的代码、纯转发文件、只剩注释的文件。
 *
 * 这些都是**线索**，不是结论：一条 `TODO` 可能正当（有主有期），一个纯转发文件可能是有意的公开面
 * （`src/index.ts` 就是入口）。事实原文照实说"这里有几处、在哪一行"，判断归策略 skill 与探针。
 *
 * 两个文本面必须分清（这是这份事实最容易出错的地方）：
 * * **注释**在 `stripLiterals`（剥掉字符串内容、保留注释）上看——标记与注释掉的代码都住在这里；
 *   在原始文本上看会把字符串里的 `'TODO'`、prompt 文案里的中文都算成标记（这个仓库自己就把提示词
 *   当字符串存，误报会成片）；
 * * **代码**在 `codeMask`（注释与字面量都掩掉）上看——"纯转发文件""只剩注释的文件"是代码形状。
 */
import { codeMask, stripComments, stripLiterals } from './tokenize.js';

/** 一处标记。 */
export interface Marker {
  line: number;
  /** 命中的那个词（`TODO` / `遗留` / …），让读的人一眼知道是哪一类。 */
  keyword: string;
  /** 那一行的原文（截断到 120 字符）。 */
  text: string;
}

/** 一处被注释掉的代码。 */
export interface CommentedCode {
  line: number;
  text: string;
}

/** 正在退场的字样：出现它们的地方值得问一句"这块还在用吗"。 */
const MARKER = /\b(TODO|FIXME|XXX|HACK)\b|@deprecated\b|\b(?:deprecated|legacy)\b|废弃|遗留|过时/;

/** 注释里长得像代码的行：以关键字开头、或是一次调用/赋值/块收尾。 */
const CODE_SHAPE =
  /(?:^|[^.\w])(?:const|let|var|function|class|if|else|for|while|switch|return|throw|import|export|await|async|try|catch|new)\b|[A-Za-z_$][\w$.]*\s*\([^)]*\)\s*[;{]?\s*$|\)\s*[;{]\s*$|=>/;

/** 注释里这一行的有效内容（`// 文本` 或块注释里的 `* 文本`），不是注释行给 null。 */
function commentPayload(line: string): string | null {
  const trimmed = line.trim();
  if (trimmed.startsWith('//')) return trimmed.slice(2).trim();
  if (trimmed.startsWith('*')) return trimmed.replace(/^\*+/, '').trim();
  return null;
}

/**
 * 一份文件里的标记（TODO / FIXME / @deprecated / 遗留 …），只在注释面上找（入参是**原文**）。
 *
 * `临时 / 暂时 / 兜底 / 兼容` 这类中文词**故意不算**：它们在正常的设计讨论里到处都是
 * （"临时目录""往磁盘写临时文件"），算进来会把真标记摊平成噪声——宁可少报，不可多报。
 */
export function markersIn(raw: string, limit = 40): Marker[] {
  const text = stripLiterals(raw);
  const found: Marker[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    const payload = commentPayload(line);
    if (!payload) continue;
    const match = MARKER.exec(payload);
    if (!match) continue;
    found.push({ line: index + 1, keyword: match[0], text: payload.slice(0, 120) });
    if (found.length >= limit) break;
  }
  return found;
}

/**
 * 被注释掉的代码：注释行里长得像代码的那些。
 *
 * 判据刻意保守（要关键字形状或调用/块收尾形状）——注释里说"这段逻辑"是正常中文，不是残留代码。
 */
export function commentedCodeIn(raw: string, limit = 20): CommentedCode[] {
  const lines = stripLiterals(raw).split('\n');
  const found: CommentedCode[] = [];
  // 块注释状态是个近似（字符串里的 `/*` 已被掩成空格）：只用来判断"这一行的 `*` 是不是注释开头"。
  let inBlock = false;
  for (const [index, line] of lines.entries()) {
    if (!inBlock && line.includes('/*')) inBlock = true;
    const payload = commentPayload(line);
    if (inBlock && line.includes('*/')) inBlock = false;
    if (!payload || payload.length < 8) continue;
    if (!CODE_SHAPE.test(payload)) continue;
    found.push({ line: index + 1, text: payload.slice(0, 120) });
    if (found.length >= limit) break;
  }
  return found;
}

/**
 * 只有 re-export 的"纯转发文件"：返回它的转发目标说明，不是纯转发给 null。
 *
 * 这里必须看**剥注释**的文本（注释剥掉、字面量保留）：`codeMask` 会把 `'./a.js'` 的内容也掩成空格，
 * 转发目标就读不出来了（首版就是这么错的，测试当场抓住）。
 */
export function barrelOf(raw: string): string | null {
  const lines = stripComments(raw)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return null;
  const reExport = /^export\s+(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"];?$/;
  const targets: string[] = [];
  for (const line of lines) {
    const match = reExport.exec(line);
    if (!match) return null;
    targets.push(match[1]!);
  }
  return targets.join('、');
}

/** 只剩注释/空白（代码掩码里一个标识符都没有）——空壳文件，通常是被搬空之后的残留。 */
export function commentOnly(raw: string): boolean {
  return !/[A-Za-z_$0-9]/.test(codeMask(raw));
}
