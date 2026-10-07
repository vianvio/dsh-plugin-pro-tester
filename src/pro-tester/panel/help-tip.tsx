/**
 * 「说明」气泡：动作那一排**最右侧那颗 ⓘ**，点开才显示解释文案。
 *
 * 为什么要有它：那些解释（两个动作各自干什么、"仅静态"是什么意思、已移除意味着什么）是**读一遍
 * 就不用再看**的东西，常驻在清单顶上只会把卡片推下去（真反馈：不用那么多说明文案）。收进弹窗后，
 * 页面上只留动作与当前状态；想不起来再点开看一眼。
 *
 * 关闭：再点一次图标 / 点气泡外面 / 按 Esc。`defaultOpen` 只给静态渲染用（测试、截图不会点）——
 * 与「发现」页的 `initialDirection` 同一个理由。
 *
 * 它不认识任何业务：正文由调用点传进来（发现页那份在 `panel/findings-help.tsx`）。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { COLORS } from './theme.js';

export function HelpTip({ children, defaultOpen = false }: { children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const box = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div ref={box} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        aria-label="说明"
        aria-expanded={open}
        title="说明"
        onClick={() => setOpen((value) => !value)}
        style={{ background: 'transparent', border: 0, padding: 0, cursor: 'pointer', lineHeight: 0, color: open ? COLORS.color : COLORS.muted }}
      >
        {/* 图标不画成字体符号：一个圈 + i，各平台都一样，也不会被当成 emoji。 */}
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 15,
            height: 15,
            borderRadius: 999,
            border: '1px solid currentColor',
            fontSize: 10,
            fontWeight: 600,
            fontStyle: 'italic',
            fontFamily: 'serif',
          }}
        >
          i
        </span>
      </button>
      {open && (
        <div
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 6px)',
            zIndex: 40,
            width: 320,
            maxWidth: 'calc(100vw - 40px)',
            maxHeight: 320,
            overflow: 'auto',
            // 实色底：气泡会压着卡片，半透明会让人以为还能看到下面那层。
            background: '#191d23',
            border: '1px solid #ffffff33',
            borderRadius: 8,
            padding: '8px 10px',
            boxShadow: '0 10px 30px #00000099',
            textAlign: 'left',
            fontSize: 11,
            lineHeight: 1.7,
            color: COLORS.muted,
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
