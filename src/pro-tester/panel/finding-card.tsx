/**
 * 一条发现的卡片：**等级一眼可见，证据要能展开**。
 *
 * 类别与严重度的中文名从 `domain/finding.ts` 取（面板不再自己抄一份标签表——同一件事有两份定义
 * 就会分叉），等级的颜色规则也是全局同一套。
 */
import { kindLabel, severityLabel } from '../domain/finding.js';
import { COLORS, severityColor } from './theme.js';
import { chip, Output } from './parts.js';
import type { Run } from './types.js';

export function FindingCard({
  finding,
  evidence,
  open,
  onToggle,
}: {
  finding: Run['findings'][number];
  evidence: Run['evidence'];
  open: boolean;
  onToggle: () => void;
}) {
  const verified = finding.evidenceLevel === 'verified';
  const own = evidence.filter((item) => finding.evidenceIds.includes(item.id));
  return (
    <div style={{ border: `1px solid ${verified ? COLORS.ok + '55' : '#ffffff1a'}`, borderRadius: 8, padding: 10, marginBottom: 8, background: '#ffffff08' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          style={{ background: 'transparent', border: 0, color: COLORS.color, cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left', padding: 0, flex: 1 }}
        >
          {open ? '▾ ' : '▸ '}
          {finding.title}
        </button>
        {chip(verified ? '✅ 已跑过' : '⚠️ 仅静态', verified ? COLORS.ok : COLORS.warn, verified ? '有真跑过的命令与输出' : '只读过代码：属于怀疑，不是 bug 列表')}
      </div>
      <div style={{ marginTop: 4 }}>
        {chip(severityLabel(finding.severity), severityColor(finding.severity))}
        {chip(kindLabel(finding.kind), COLORS.accent)}
        {chip(finding.area, COLORS.muted)}
        {finding.where && <code style={{ fontSize: 11, color: COLORS.muted }}>{finding.where}</code>}
      </div>
      {open && (
        <div style={{ marginTop: 8, fontSize: 12, lineHeight: 1.6 }}>
          {finding.repro.length > 0 && (
            <>
              <div style={{ color: COLORS.muted }}>复现</div>
              <ol style={{ margin: '2px 0 6px', paddingLeft: 18 }}>
                {finding.repro.map((step, index) => (
                  <li key={index}>
                    <code style={{ fontSize: 11 }}>{step}</code>
                  </li>
                ))}
              </ol>
            </>
          )}
          {finding.expected && (
            <div>
              <span style={{ color: COLORS.muted }}>期望：</span>
              {finding.expected}
            </div>
          )}
          {finding.observed && (
            <div>
              <span style={{ color: COLORS.muted }}>实际：</span>
              {finding.observed}
            </div>
          )}
          <div style={{ marginTop: 4 }}>
            <span style={{ color: COLORS.muted }}>根因：</span>
            {finding.cause}
          </div>
          {finding.fix && (
            <div style={{ marginTop: 4 }}>
              <span style={{ color: COLORS.muted }}>改法：</span>
              {finding.fix}
            </div>
          )}
          {finding.test && (
            <div style={{ marginTop: 4 }}>
              <span style={{ color: COLORS.muted }}>能抓住它的测试：</span>
              {finding.test}
            </div>
          )}
          {own.length > 0 && (
            <div style={{ marginTop: 6 }}>
              <div style={{ color: COLORS.muted }}>证据（{own.length} 条）</div>
              {own.map((item) => (
                <Output key={item.id} evidence={item} />
              ))}
            </div>
          )}
          {!verified && <div style={{ marginTop: 6, color: COLORS.warn, fontSize: 11 }}>这条还没有跑过的证据：先构造输入跑一遍，再把它拿出去当结论。</div>}
        </div>
      )}
    </div>
  );
}
