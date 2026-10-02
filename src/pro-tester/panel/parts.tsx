/**
 * 面板的小件：标签、小节标题、证据输出框。
 *
 * 都是"看一眼就懂"的东西，所以放在一个文件里；真正有状态的组件（发现卡片、仓库树、各页签）
 * 各占一个文件。
 */
import { useState, type ReactNode } from 'react';
import { COLORS } from './theme.js';
import type { Run } from './types.js';

export const chip = (label: string, color: string, title?: string) => (
  <span
    key={label}
    title={title}
    style={{ display: 'inline-block', padding: '1px 6px', marginRight: 4, borderRadius: 999, border: `1px solid ${color}66`, color, fontSize: 11, lineHeight: '16px' }}
  >
    {label}
  </span>
);

export const section = (title: string, extra?: ReactNode) => (
  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', margin: '14px 0 6px' }}>
    <strong style={{ fontSize: 12, letterSpacing: 0.4, textTransform: 'uppercase', color: COLORS.muted }}>{title}</strong>
    {extra}
  </div>
);

/** 一条命令的输出：默认收起来，展开才看全文——面板是给人扫的，不是日志窗口。 */
export function Output({ evidence }: { evidence: Run['evidence'][number] }) {
  const [open, setOpen] = useState(false);
  const lines = evidence.output.split('\n');
  const preview = lines.slice(0, 6).join('\n');
  return (
    <div style={{ marginTop: 4 }}>
      <code style={{ fontSize: 11, color: COLORS.accent, wordBreak: 'break-all' }}>{evidence.command || '(没有命令)'}</code>
      {evidence.exitCode !== undefined && <span style={{ fontSize: 11, color: evidence.exitCode === 0 ? COLORS.muted : COLORS.bad }}> → exit {evidence.exitCode}</span>}
      <pre style={{ margin: '4px 0 0', padding: 8, background: '#00000040', borderRadius: 6, fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', maxHeight: open ? 420 : 96, overflow: 'auto' }}>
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
