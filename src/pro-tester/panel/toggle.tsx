/**
 * 面板从哪打开：输入框旁的一个按钮。
 *
 * 面板本体挂在 DSH 右侧那根**共享的栏**里（`shell.overlay` → `DockHost`），所以这里只负责
 * 开关与"把当前会话的工作区带进去"——`cwd` 每次渲染都是新的（会话可切换），面板体里现读，
 * 它决定"按提交记录"那一栏列出谁。
 */
import { useEffect, useState } from 'react';
import { dockStore } from '../../../vendor/plugin-shared/dock/dock-store.js';
import { ProTesterPanel } from './view.js';
import { COLORS } from './theme.js';
import type { Call } from './types.js';

export const PANEL_ID = 'pro-tester';

export function ProTesterToggle({ call, cwd, sessionId }: { call: Call; cwd?: string; sessionId?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) {
      dockStore.close(PANEL_ID);
      return;
    }
    dockStore.set({ id: PANEL_ID, order: 30, title: '测试工程', render: () => <ProTesterPanel call={call} cwd={cwd} sessionId={sessionId} />, onClose: () => setOpen(false) }, true);
  }, [open, call, cwd, sessionId]);
  useEffect(() => () => dockStore.close(PANEL_ID), []);
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label="打开测试工程面板"
      title="测试工程：并行探针 + 证据追踪 + 报告"
      onClick={() => setOpen((value) => !value)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        border: `1px solid ${open ? COLORS.accent : '#8885'}`,
        borderRadius: 18,
        padding: '5px 11px',
        fontSize: 12,
        color: open ? COLORS.accent : 'inherit',
        background: open ? `${COLORS.accent}10` : 'transparent',
        cursor: 'pointer',
      }}
    >
      🧪 测试
    </button>
  );
}
