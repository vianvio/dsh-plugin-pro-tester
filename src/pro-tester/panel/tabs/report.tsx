/**
 * 「报告」页签：宿主渲染好的 Markdown 原文。
 *
 * 面板不重新排版报告——报告就是交付物本身（工具 `tester_report` 返回的是同一份）。面板只是
 * 把它显示出来，外加一个"重新生成"。
 */
import { section } from '../parts.js';
import { COLORS } from '../theme.js';

export function ReportTab({ report, onReload }: { report: string; onReload: () => void }) {
  return (
    <>
      {section(
        '报告',
        <button type="button" onClick={onReload} style={{ background: 'transparent', border: `1px solid #ffffff33`, color: COLORS.muted, borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer' }}>
          重新生成
        </button>,
      )}
      <pre style={{ margin: 0, padding: 8, background: '#00000040', borderRadius: 6, fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{report || '（还没生成：切到这个页签会自动生成一份）'}</pre>
    </>
  );
}
