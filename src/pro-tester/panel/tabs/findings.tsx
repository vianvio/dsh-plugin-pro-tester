/**
 * 「发现」页签：按"能复现的先说"排序，等级一眼可见。
 *
 * 排序用 `domain/finding.ts` 的 `compareFindings`——与报告同一份规则。面板里自己再写一遍
 * 会让"面板上排第一"和"报告里排第一"变成两条不同的规则。
 */
import { compareFindings, scorecard } from '../../domain/finding.js';
import { FindingCard } from '../finding-card.js';
import { section } from '../parts.js';
import { COLORS } from '../theme.js';
import type { Run } from '../types.js';

export function FindingsTab({ run, openFinding, onToggle }: { run: Run; openFinding: string; onToggle: (id: string) => void }) {
  const cards = scorecard(run);
  return (
    <>
      {section(
        `发现（${cards.total}）`,
        <span style={{ fontSize: 11, color: COLORS.muted }}>已验证 {cards.verified} · 仅静态 {cards.static}</span>,
      )}
      {cards.static > 0 && (
        <div style={{ fontSize: 11, color: COLORS.warn, marginBottom: 8 }}>
          "仅静态"是只读过代码的怀疑，**不是 bug 列表**：拿去改之前先跑一遍。
        </div>
      )}
      {run.findings.length === 0 && <div style={{ color: COLORS.muted, fontSize: 12 }}>还没有记录发现。</div>}
      {[...run.findings].sort(compareFindings).map((finding) => (
        <FindingCard
          key={finding.id}
          finding={finding}
          evidence={run.evidence}
          open={openFinding === finding.id}
          onToggle={() => onToggle(finding.id)}
        />
      ))}
    </>
  );
}
