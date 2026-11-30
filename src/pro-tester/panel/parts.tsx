/**
 * 面板的小件：标签、小节标题、证据输出框。
 *
 * 都是"看一眼就懂"的东西，所以放在一个文件里；真正有状态的组件（发现卡片、仓库树、各页签）
 * 各占一个文件。
 */
import { useState, type ReactNode } from 'react';
import { COLORS, tint } from './theme.js';
import { ABBREVIATED_COMMAND_NOTE, isAbbreviatedCommand } from '../domain/temp-files.js';
import type { Run } from './types.js';

export const chip = (label: ReactNode, color: string, title?: string) => (
  <span
    title={title}
    style={{ display: 'inline-block', padding: '1px 6px', marginRight: 2, borderRadius: 4, border: `1px solid ${tint(color, 19)}`, background: tint(color, 4), color, fontSize: 10, lineHeight: '17px', whiteSpace: 'normal', overflowWrap: 'anywhere' }}
  >
    {label}
  </span>
);

/**
 * 面板上会动的两样东西的关键帧：核验中的**呼吸小点**、动作按钮上的**转圈**。
 *
 * 由 `ProTesterPanel` 在根节点注入一次；静态渲染（测试、截图）里它们就是静止的图形——
 * 信息不靠动画传达，动画只是让人一眼扫到。
 */
export const PANEL_KEYFRAMES = '@keyframes pt-pulse{0%,100%{opacity:.2}50%{opacity:1}}@keyframes pt-spin{to{transform:rotate(360deg)}}';

export const Pulse = () => (
  <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: 999, background: COLORS.accent, marginRight: 4, animation: 'pt-pulse 1.1s ease-in-out infinite' }} />
);

/**
 * 按钮上的 loading 转圈：**同一个动作正在跑**（面板在投递 / 复核在核验 / 主对话在干活）。
 *
 * 颜色走 `currentColor`：按宿主按钮各自的前景色显示，不再开第二张配色表。
 */
export const Spinner = () => (
  <span
    aria-hidden="true"
    style={{ display: 'inline-block', width: 9, height: 9, marginRight: 4, borderRadius: 999, border: '2px solid currentColor', borderTopColor: 'transparent', animation: 'pt-spin .8s linear infinite' }}
  />
);

/**
 * 次要动作按钮（复制报告 / 刷新 / 清空 / 重新读 / 载入仓库…）：**样式只有这一份**。
 *
 * 从前这行内联在 4 个文件里逐字重复——改一处颜色要满屏找，找漏一处就是"同一屏上两种按钮"。
 * 颜色也走 `COLORS`（字面量 `#ffffff33` 是上一版的分叉点）。
 */
export const secondaryButton = { background: 'transparent', border: `1px solid ${COLORS.border}`, color: COLORS.muted, borderRadius: 6, padding: '5px 9px', fontSize: 11, cursor: 'pointer' } as const;

/** 面板上的卡片容器：边框/底色/圆角只在这里写一次（以前 process / repo-picker / direction-bar 各一份）。 */
export const card = { border: `1px solid ${COLORS.border}`, borderRadius: 10, padding: 14, marginTop: 12, background: COLORS.surface } as const;

export const section = (title: string, extra?: ReactNode) => (
  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', margin: '14px 0 6px' }}>
    <strong style={{ fontSize: 12, letterSpacing: 0.4, textTransform: 'uppercase', color: COLORS.muted }}>{title}</strong>
    {extra}
  </div>
);

/**
 * 代码块（等宽、深底、可滚动）的**唯一原语**：证据输出与方案代码预览共用一份。
 *
 * 从前这两处各维护一份 `<pre>` 样式，已经分叉（margin 4px vs 6px、maxHeight 420/96 vs 320）——
 * 同一屏里就是两种代码块（真发现 f_b57cdd8c）。高度由调用点传：证据折叠 96 / 展开 420；方案 320。
 */
export const codeBlock = (maxHeight: number) =>
  ({ margin: '4px 0 0', padding: 8, background: COLORS.code, borderRadius: 6, fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap' as const, maxHeight, overflow: 'auto' as const });

/** 一条命令的输出：默认收起来，展开才看全文——面板是给人扫的，不是日志窗口。 */
export function Output({ evidence }: { evidence: Run['evidence'][number] }) {
  const [open, setOpen] = useState(false);
  const lines = evidence.output.split('\n');
  const preview = lines.slice(0, 6).join('\n');
  return (
    <div style={{ marginTop: 4 }}>
      <code style={{ fontSize: 11, color: COLORS.accent, wordBreak: 'break-all' }}>{evidence.command || '(没有命令)'}</code>
      {/* 缩写的命令在报告里也复跑不了——面板当场标出来（判据与报告同一份：domain/temp-files.ts）。 */}
      {isAbbreviatedCommand(evidence.command) && (
        <div style={{ fontSize: 10, color: COLORS.muted }}>{ABBREVIATED_COMMAND_NOTE}</div>
      )}
      {evidence.exitCode !== undefined && <span style={{ fontSize: 11, color: evidence.exitCode === 0 ? COLORS.muted : COLORS.bad }}> → exit {evidence.exitCode}</span>}
      <pre style={codeBlock(open ? 420 : 96)}>
        {open ? evidence.output : preview}
      </pre>
      {(lines.length > 6 || evidence.truncated) && (
        <button type="button" onClick={() => setOpen((value) => !value)} style={{ background: 'transparent', border: 0, color: COLORS.accent, cursor: 'pointer', fontSize: 11, padding: 0 }}>
          {open ? '收起' : `展开${evidence.truncated ? '（原始输出曾被截断）' : ''}`}
        </button>
      )}
    </div>
  );
}
