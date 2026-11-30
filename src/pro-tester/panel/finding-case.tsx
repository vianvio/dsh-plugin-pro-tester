/**
 * 「用例」这一块：**这段代码能不能跑、跑过没有、跑出来是什么**。
 *
 * 为什么单独成文件：发现卡片（`finding-card.tsx`）本来就长，而"用例怎么显示"是自成一件事——
 * 标题旁的一颗 chip（跑过 / 没跑 / 抓住现象 / 通过 / 无用例）、展开时的代码块与落点、
 * 以及那颗「跑用例」按钮。发现与报告说的是同一份事实（`domain/case.ts` 判的），这里只负责显示。
 *
 * 判据不在这里：`isRunnable` / `caseStats` 在 `domain/case.ts`；真跑在 `dispatch/run-case.ts`。
 */
import { caseOutcomeLabel, caseOutcomeNote, caseOutcomeOf, isRunnable } from '../domain/case.js';
import { COLORS } from './theme.js';
import { chip, codeBlock } from './parts.js';
import type { Finding } from '../domain/types.js';
import type { ReactNode } from 'react';

/**
 * 标题旁那颗 chip：这条发现的用例现在是什么状态（一句话说清，鼠标停着有解释）。
 *
 * 判词取 `caseOutcomeOf`——**这里不许自己看 `exitCode` 判**。真发现：超时（exit 124）与"命令不存在"
 * （exit 127）从前都落进了"用例抓住现象"，同一份报告里既写"超时"又写"现象被抓住"。
 */
export function caseChip(finding: Finding): ReactNode {
  const item = finding.case;
  const last = item?.run;
  const runnable = isRunnable(item);
  const outcome = caseOutcomeOf(last);
  if (!runnable) return chip('无用例', COLORS.warn, '这条发现没有可执行用例（只有一句话）：能写成用例的请补上——跑不出来的结论，可信度不一样。');
  if (!last || !outcome) return chip('有用例 · 未跑', COLORS.accent, '这条发现带可执行用例，还没跑过：展开卡片点「跑用例」，输出会归档成证据。');
  const label = caseOutcomeLabel(outcome);
  return chip(
    `用例${label}`,
    outcome === 'passed' ? COLORS.ok : outcome === 'caught' ? COLORS.bad : COLORS.warn,
    `这条发现带的用例最近一次：${label}（exit ${last.exitCode}）。${caseOutcomeNote(outcome)}`,
  );
}

/** 展开后的那段：代码（照着能复跑）+ 跑法 + 「跑用例」按钮 + 上一次的回话。 */
export function FindingCaseBlock({
  finding,
  busy,
  runningCase,
  onRunCase,
  caseNote,
  caseNoteBad,
}: {
  finding: Finding;
  busy?: boolean;
  runningCase?: boolean;
  onRunCase?: () => void;
  caseNote?: string;
  caseNoteBad?: boolean;
}) {
  const item = finding.case;
  const last = item?.run;
  const outcome = caseOutcomeOf(last);
  if (!isRunnable(item)) {
    return (
      <div style={{ marginTop: 6, color: COLORS.warn, fontSize: 11 }}>
        这条发现没有可执行用例（只有一句话）：能写成用例的，让它用 `tester_finding` 的 `case` 补上——跑得出来的结论才站得住。
      </div>
    );
  }
  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ color: COLORS.muted }}>
        用例（可执行）
        {last && outcome && (
          <span style={{ color: outcome === 'passed' ? COLORS.ok : outcome === 'caught' ? COLORS.bad : COLORS.warn }}>
            {' '}· 最近一次 {caseOutcomeLabel(outcome)}（exit {last.exitCode}，{when(last.at)}）：{caseOutcomeNote(outcome)}
          </span>
        )}
        {item?.target && <code style={{ marginLeft: 6, fontSize: 11 }}>{item.target}</code>}
      </div>
      {item?.command && <div style={{ fontSize: 11, color: COLORS.muted }}>跑法：<code>{item.command}</code></div>}
      <pre style={codeBlock(220)}>{item?.code ?? ''}</pre>
      {onRunCase && (
        <button
          type="button"
          disabled={busy || runningCase}
          onClick={onRunCase}
          style={{ ...caseButtonStyle, color: COLORS.accent, cursor: busy || runningCase ? 'default' : 'pointer' }}
          title="宿主会把这段用例落盘到被测仓库里真跑一遍，输出按证据归档（不通过/失败都如实记录）"
        >
          {runningCase ? '执行中…' : last ? '再跑一次' : '跑用例'}
        </button>
      )}
      <div style={{ fontSize: 11, color: COLORS.muted, marginTop: 2 }}>
        断言写的是<strong>正确行为</strong>：跑失败 = 现象被抓住（那段输出就是证据）；跑通过 = 这条路径当前没问题。
      </div>
      {caseNote && <div style={{ fontSize: 11, color: caseNoteBad ? COLORS.bad : COLORS.ok, marginTop: 2 }}>{caseNote}</div>}
    </div>
  );
}

/** 时间显示：与发现页其它地方一致（本地时间）。 */
const when = (at: number): string => new Date(at).toLocaleTimeString();

/** 「跑用例」按钮：与发现页的次要按钮同一族。 */
const caseButtonStyle = { background: 'transparent', border: `1px solid ${COLORS.border}`, borderRadius: 6, padding: '2px 8px', fontSize: 11, color: COLORS.muted, marginTop: 4 } as const;
