/**
 * 事实输出的两条共用格式：**截断要如实说**、**读不了的文件要列出来**。
 *
 * 这两件事从前每个提供方各写一遍（perf 写了截断、logs 忘了写；size 对读不了的文件给 0，
 * duplicates 干脆不提）。收在一处，新增提供方就不会再漏。
 */
import { showPath } from './fs.js';
import type { SourceAccess } from './imports.js';

/**
 * 一份清单：超过 `max` 条就只列前 `max` 条，并追加一行"还有几条未列出"。
 *
 * 不写这一行，探针会把"前 N 条"当成"全部"——perf 事实的注释里已经记过一次这个教训。
 */
export function truncatedList(items: string[], empty: string, max: number, note?: (rest: number) => string): string {
  if (!items.length) return empty;
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  if (rest <= 0) return shown.join('\n');
  return `${shown.join('\n')}\n${note ? note(rest) : `…（还有 ${rest} 条未列出）`}`;
}

/** 读不动的文件逐行：`读不了，未计入：<路径>：<原因>`。 */
export function unreadableLines(source: SourceAccess, files: readonly string[], root: string): string[] {
  return source.unreadableOf(files).map(({ file, reason }) => `读不了，未计入：${showPath(root, file)}：${reason}`);
}

/** 把"读不了的文件"接在一份事实的输出后面；没有就不动。 */
export function withUnreadable(output: string, lines: string[]): string {
  if (!lines.length) return output;
  return `${output}\n\n这些文件读不了，没有计入上面这份事实：\n${lines.join('\n')}`;
}
