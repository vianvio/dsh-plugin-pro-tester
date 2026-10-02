/**
 * 「方案」页签：单测与端到端各若干条。
 *
 * 空的时候给出的是**下一步动作**（用 tester_plan 补），而不是一句"暂无数据"——面板要教人怎么用，
 * 而不是只说"没有"。
 */
import { section } from '../parts.js';
import { COLORS } from '../theme.js';
import type { Run } from '../types.js';

export function PlanTab({ run }: { run: Run }) {
  const list = (title: string, items: string[], empty: string) => (
    <>
      {section(`${title}（${items.length}）`)}
      {items.length === 0 ? (
        <div style={{ color: COLORS.muted, fontSize: 12 }}>{empty}</div>
      ) : (
        <ol style={{ paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ol>
      )}
    </>
  );

  return (
    <>
      {list('单元测试', run.plan.unit, '还没记：用 tester_plan 补。')}
      {list('端到端', run.plan.e2e, '还没记。')}
    </>
  );
}
