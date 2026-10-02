/**
 * 面板的配色。与 Agent Mesh 面板同一族：深色底、低饱和边框、少数强调色。
 *
 * 单独一份而不是每处内联，是因为"错误红"必须处处一致——同一屏上两种红，人会开始猜它们
 * 是不是不同的东西。
 */
export const COLORS = {
  background: '#1b1d21',
  color: '#e6e6e6',
  border: '1px solid #ffffff1a',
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
