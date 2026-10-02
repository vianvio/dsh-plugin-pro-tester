/**
 * 面板从哪打开：会话头部**右上角工具区**的一个按钮。
 *
 * 面板本体挂在 DSH 右侧那根**共享的栏**里（`shell.overlay` → `DockHost`），所以这里只负责
 * 开关与"把当前会话带进去"——`session` 是一个**活读取**（会话可以随时切），面板每次渲染现取，
 * 它决定"按提交记录"那一栏列出谁。
 */
import { useEffect, useState } from 'react';
import { dockStore } from '../../utils/dock/dock-store.js';
import { ProTesterPanel } from './view.js';
import { COLORS } from './theme.js';
import type { Call, PanelSession } from './types.js';

export const PANEL_ID = 'pro-tester';

export function ProTesterToggle({ call, session, cwd, sessionId }: { call: Call; session?: () => PanelSession; cwd?: string; sessionId?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) {
      dockStore.close(PANEL_ID);
      return;
    }
    dockStore.set({ id: PANEL_ID, order: 30, title: '测试专家', render: () => <ProTesterPanel call={call} session={session} cwd={cwd} sessionId={sessionId} />, onClose: () => setOpen(false) }, true);
  }, [open, call, session, cwd, sessionId]);
  useEffect(() => () => dockStore.close(PANEL_ID), []);
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label="打开测试专家面板"
      title="测试专家：并行探针 + 证据追踪 + 报告"
      onClick={() => setOpen((value) => !value)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 5,
        border: `1px solid ${open ? COLORS.accent : '#8885'}`,
        borderRadius: 14,
        // 头部工具区里的控件都比输入框旁紧凑一档，这个按钮跟着它们走。
        padding: '3px 9px',
        fontSize: 11,
        lineHeight: '16px',
        color: open ? COLORS.accent : 'inherit',
        background: open ? `${COLORS.accent}10` : 'transparent',
        cursor: 'pointer',
      }}
    >
      🧪 测试专家
    </button>
  );
}
