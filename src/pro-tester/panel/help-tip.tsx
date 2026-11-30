/**
 * 「说明」：动作行最右侧那颗 ⓘ 点开的**全局弹窗**。
 *
 * 为什么是全局弹窗，不是贴着按钮的小气泡：那一小块地方根本放不下这些说明——真反馈"看都看不清"
 * （320px 宽、11px 字、还压在卡片上）。说明是**读完就关**的东西，占一次全屏换来正常字号与亮一点
 * 的颜色，值。
 *
 * 关闭：右上角 × / 点遮罩 / Esc。`defaultOpen` 只给静态渲染用（测试、截图不会点）——
 * 与「发现」页的 `initialDirection` 同一个理由。
 *
 * 它不认识任何业务：正文由调用点传进来（发现页那份在 `panel/findings-help.tsx`）。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { COLORS } from './theme.js';

/** 弹窗正文的颜色：比 `COLORS.muted` 亮一档（说明是要读的，不是背景注解）。 */
const DIALOG_TEXT = COLORS.color;

export function HelpTip({ children, defaultOpen = false, title = '说明' }: { children: ReactNode; defaultOpen?: boolean; title?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (!open) return undefined;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [open]);

  return (
    <>
      <button
        type="button"
        aria-label="说明"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="说明"
        onClick={() => setOpen(true)}
        style={{ background: 'transparent', border: 0, padding: 0, cursor: 'pointer', lineHeight: 0, color: open ? COLORS.color : COLORS.muted }}
      >
        {/* 图标不画成字体符号：一个圈 + i，各平台都一样，也不会被当成 emoji。 */}
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 16,
            height: 16,
            borderRadius: 999,
            border: '1px solid currentColor',
            fontSize: 11,
            fontWeight: 600,
            fontStyle: 'italic',
            fontFamily: 'serif',
          }}
        >
          i
        </span>
      </button>
      {open && (
        // 遮罩铺满整个视口：面板挂在 dock 的层叠上下文里，`fixed` 就能盖住整屏——侧栏的 overflow 裁不掉它。
        <div
          onMouseDown={() => setOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 9999, background: COLORS.mask, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onMouseDown={(event) => event.stopPropagation()}
            style={{
              width: 'min(700px, 100%)',
              maxHeight: '82vh',
              overflow: 'auto',
              background: COLORS.elevated,
              border: `1px solid ${COLORS.border}`,
              borderRadius: 10,
              padding: '12px 16px 14px',
              boxShadow: `0 24px 60px ${COLORS.shadow}`,
              textAlign: 'left',
              fontSize: 12,
              lineHeight: 1.85,
              color: DIALOG_TEXT,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
              <strong style={{ flex: 1, fontSize: 13, color: COLORS.color }}>{title}</strong>
              <button type="button" aria-label="关闭" onClick={() => setOpen(false)} style={{ background: 'transparent', border: 0, color: COLORS.muted, cursor: 'pointer', padding: 0, fontSize: 18, lineHeight: 1 }}>
                ×
              </button>
            </div>
            {children}
          </div>
        </div>
      )}
    </>
  );
}
