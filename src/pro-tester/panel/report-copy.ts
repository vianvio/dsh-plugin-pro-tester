/**
 * 「复制报告」按下去之后，那颗按钮该说什么——**纯判据，单独成文件是为了能直接被测**。
 *
 * 为什么要有它（真发现）：报告会同时落成文件，端点把落盘结果放在回执的 `saved` 里，而客户端从前只读
 * `report`、随后无条件写「已复制」——**落盘成功与失败长得一模一样**，"面板会显示没落盘"那句承诺
 * 只存在于宿主侧的注释里（`saved` 是个没有消费者的字段）。
 *
 * 三条分支各自要说清的事：
 *
 * * 落上了：把**落点**说出来（用户要能打开它，这是交付物）；
 * * 没落上：直说"没落盘"（复制本身仍然可用——文字在剪贴板里）；
 * * 回执里没有 `saved`（宿主半是旧代码、或没注入落盘面）：只说"已复制"，不许编一个路径出来。
 */
export interface ReportCopyReply {
  report?: string;
  saved?: { path?: string; error?: string } | undefined;
}

export function reportCopyLabel(reply: ReportCopyReply): string {
  const saved = reply.saved;
  if (saved?.error) return '已复制，但报告没落盘';
  if (saved?.path) return `已复制 · 报告在 ${saved.path}`;
  return '已复制';
}

/** 这颗按钮的文案是不是一个"要提醒用户"的结局（面板据此把它标成警告色）。 */
export const isReportCopyWarning = (label: string): boolean => label === '复制失败' || label.startsWith('已复制，但');
