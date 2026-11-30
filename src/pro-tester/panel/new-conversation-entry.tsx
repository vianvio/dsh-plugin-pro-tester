/**
 * 空白新会话没有 conversation.view；从输入区打开同一份测试面板。
 * DSH 的 input.dock 锚点是 display:contents，子组件的 order 可将入口排到 composer.bar 后。
 * dialog 使用浏览器顶层，避免宿主滚动容器裁切；执行时由宿主正式启用这个主会话。
 */
import { useEffect, useRef, useState } from 'react';
import { ProTesterPanel } from './view.js';
import { Icon } from './icons.js';
import { COLORS, THEME_STYLE } from './theme.js';
import type { Call, PanelSession } from './types.js';

export interface NewConversationEntryProps {
  /** conversation.input.dock 的 owner currency，随空白状态变化重渲染。 */
  session?: { blank?: boolean };
  call: Call;
  panelSession: () => PanelSession;
}

export const NEW_CONVERSATION_STYLE = `
${THEME_STYLE}
.pt-new-entry{order:1;display:flex;justify-content:center;padding:12px 16px 8px}
.pt-new-entry-button{display:inline-flex;align-items:center;gap:8px;min-height:36px;padding:7px 16px;border:1px solid ${COLORS.border};border-radius:999px;background:transparent;color:${COLORS.muted};font:inherit;font-size:13px;cursor:pointer;transition:background .15s,color .15s}
.pt-new-entry-button:hover{background:${COLORS.hover};color:${COLORS.color}}
.pt-new-entry-button:focus-visible,.pt-new-entry-close:focus-visible{outline:2px solid ${COLORS.accent};outline-offset:3px}
.pt-new-entry-dialog{box-sizing:border-box;width:min(1180px,calc(100vw - 48px));height:min(860px,calc(100dvh - 64px));max-width:none;max-height:none;padding:0;border:1px solid ${COLORS.border};border-radius:16px;background:${COLORS.background};color:${COLORS.color};box-shadow:0 20px 80px ${COLORS.shadow};overflow:hidden}
.pt-new-entry-dialog[open]{display:flex;flex-direction:column}
.pt-new-entry-dialog::backdrop{background:${COLORS.mask}}
.pt-new-entry-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;flex:none;padding:12px 20px;border-bottom:1px solid ${COLORS.border};font-size:12px;color:${COLORS.muted}}
.pt-new-entry-close{display:inline-flex;align-items:center;gap:8px;border:0;border-radius:6px;background:transparent;color:${COLORS.color};padding:5px 8px;font:inherit;font-size:12px;cursor:pointer}
.pt-new-entry-close:hover{background:${COLORS.hover}}
.pt-new-entry-body{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0;overflow:hidden}
@media(max-width:640px){.pt-new-entry-dialog{width:calc(100vw - 16px);height:calc(100dvh - 24px);border-radius:12px}.pt-new-entry-heading{padding:10px 12px}}
`;

export function NewConversationEntry({ session, call, panelSession }: NewConversationEntryProps) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const blank = session?.blank === true;
  const current = panelSession();
  useEffect(() => {
    // 切会话才收起。诊断启动会让空白主会话变成正式会话，此时保留正在看的进度。
    setOpen(false);
  }, [current.id]);
  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);
  if (!blank && !open) return null;
  return (
    <div className="pt-new-entry pt-theme" data-pro-tester-new-entry="">
      <style>{NEW_CONVERSATION_STYLE}</style>
      {blank && <button type="button" className="pt-new-entry-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="scan" size={16} />测试专家
      </button>}
      {open && (
        <dialog ref={dialog} className="pt-new-entry-dialog pt-theme" aria-label="测试专家" onCancel={() => setOpen(false)} onClose={() => setOpen(false)} onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
          <header className="pt-new-entry-heading">
            <span>当前对话的测试工作台</span>
            <button type="button" className="pt-new-entry-close" onClick={() => setOpen(false)} aria-label="关闭测试专家，返回对话">
              返回对话 <span aria-hidden="true">×</span>
            </button>
          </header>
          <div className="pt-new-entry-body">
            <ProTesterPanel call={call} session={panelSession} sessionId={current.id} cwd={current.cwd} />
          </div>
        </dialog>
      )}
    </div>
  );
}
