/**
 * 面板的配色。与 Agent Mesh 面板同一族：深色底、低饱和边框、少数强调色。
 *
 * 单独一份而不是每处内联，是因为"错误红"必须处处一致——同一屏上两种红，人会开始猜它们
 * 是不是不同的东西。
 *
 * 只留**真在用**的那几个：这里曾经还有 `background` / `border`，但组件各自内联了同样的值，
 * 于是"权威那份"成了死代码——定义与用法分叉，改哪边都不对（要么删、要么让组件用它，这里选了删）。
 */
export const COLORS = {
  color: '#e6e6e6',
  muted: '#9aa0a6',
  accent: '#4c9aff',
  /** 次要动作的实色按钮底：比背景亮一档的实色（不用半透明，免得跟背景混出脏色）。 */
  neutral: '#2b313a',
  ok: '#3fb950',
  warn: '#d29922',
  bad: '#f85149',
} as const;

/** 严重度 → 颜色（阻塞最刺眼，nit 退回灰）。 */
export const severityColor = (severity: string): string =>
  severity === 'blocker' ? COLORS.bad : severity === 'major' ? COLORS.warn : COLORS.muted;
