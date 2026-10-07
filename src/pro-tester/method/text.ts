/**
 * 提示词与报告共用的文本小工具：**围栏**与"命令 + 输出"的块。
 *
 * 为什么单独一份：这段围栏（挑一个比内容里最长的反引号还长的围栏，免得被内容里的 ``` 提前关掉）
 * 曾经在三个地方各写一遍（`reporting/markdown.ts`、`analysis/collect.ts`、`dispatch/check.ts`）——
 * 两份逐字相同、一份是超集。文本工具的重复不像逻辑重复那么显眼，但"改一处漏一处"的后果一样：
 * 某一份又开始被内容里的反引号截断，而另一份不会。
 */
export const fence = (text: string, language = ''): string => {
  const longest = Math.max(3, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length + 1));
  const barrier = '`'.repeat(longest);
  return `${barrier}${language}\n${text}\n${barrier}`;
};

/** 一条"命令 → 输出"的块（证据在提示词/报告里长什么样，两边同一份）。 */
export const commandBlock = (input: { command: string; output: string; exitCode?: number; index: number }): string =>
  `### ${input.index + 1}. \`${input.command || '(没有命令)'}\`${input.exitCode === undefined ? '' : ` → exit ${input.exitCode}`}\n${fence(input.output || '(无输出)')}`;
