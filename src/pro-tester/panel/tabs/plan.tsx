/**
 * 「方案」页签：**从这批发现推出来的一份可执行的测试方案**——每条都是能落盘、能跑的测试用例代码。
 *
 * 真反馈：「端到端测试方案应该是具体的测试用例代码，并且可交互执行的，而不是现在这样只是文字描述」。
 * 所以这一页不列句子：每条方案有 `title`（测哪条路径）、`target`（落到哪个文件）、**代码**（可展开）、
 * 一个「运行」按钮（宿主落盘真跑，输出按证据归档），以及最近一次的结果。还只有描述、没有代码的条目
 * 会被标成「还只是描述」——不假装它能跑。
 *
 * 面板不推导任何东西：能不能跑、跑过没有，读的都是 `domain/plan.ts` 的判据。
 */
import { useState } from 'react';
import { isRunnable, planStats } from '../../domain/plan.js';
import { card as cardStyle, codeBlock, section } from '../parts.js';
import { COLORS, severityColor } from '../theme.js';
import type { PanelEndpoint } from '../../domain/panel-endpoints.js';
import type { PlanItem } from '../../domain/types.js';
import type { Run } from '../types.js';

const when = (at: number): string => new Date(at).toLocaleTimeString();

export interface PlanTabProps {
  run: Run;
  /** 「运行」要它：把这条方案的代码写进仓库并实际执行（用例在 `dispatch/run-plan.ts`，IO 由宿主注入）。 */
  sessionId?: string;
  busy?: boolean;
  error?: string;
  act?: (endpoint: PanelEndpoint, payload?: unknown) => Promise<any>;
}

export function PlanTab({ run, sessionId, busy, error, act }: PlanTabProps) {
  const stats = planStats(run);
  const [openCode, setOpenCode] = useState('');
  const [running, setRunning] = useState('');
  const [note, setNote] = useState('');
  const [noteBad, setNoteBad] = useState(false);

  const runItem = async (item: PlanItem) => {
    if (!act) return;
    setNoteBad(false);
    setRunning(item.id);
    setNote(`正在执行「${item.title.slice(0, 30)}」…`);
    const reply = (await act('pro-tester/run-plan', { id: item.id, sessionId })) as { exitCode?: number; command?: string } | undefined;
    setRunning('');
    if (!reply) {
      setNoteBad(true);
      setNote(`这条执行失败：${error || '宿主没有回话——看顶上那条报错。'}`);
      return;
    }
    setNote(`「${item.title.slice(0, 30)}」${reply.exitCode === 0 ? '通过' : `失败（exit ${reply.exitCode}）`}：输出已归档成证据。`);
  };

  const card = (item: PlanItem) => {
    const last = item.run;
    const runnable = isRunnable(item);
    const opened = openCode === item.id;
    return (
      <div key={item.id} style={cardStyle}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setOpenCode(opened ? '' : item.id)}
            aria-expanded={opened}
            style={{ background: 'transparent', border: 0, color: COLORS.color, cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left', padding: 0, flex: 1 }}
          >
            {opened ? '▾ ' : '▸ '}
            {item.title}
          </button>
          {runnable ? (
            last ? (
              <span style={{ fontSize: 11, color: last.exitCode === 0 ? COLORS.ok : COLORS.bad }}>
                {last.exitCode === 0 ? '通过' : `失败 exit ${last.exitCode}`} · {when(last.at)}
              </span>
            ) : (
              <span style={{ fontSize: 11, color: COLORS.muted }}>尚未执行</span>
            )
          ) : (
            <span style={{ fontSize: 11, color: COLORS.warn }}>还只是描述（没有可执行代码）</span>
          )}
          {act && runnable && (
            <button
              type="button"
              disabled={busy || running === item.id}
              onClick={() => void runItem(item)}
              style={{ ...smallButtonStyle, color: COLORS.accent, cursor: busy || running === item.id ? 'default' : 'pointer' }}
            >
              {running === item.id ? '执行中…' : last ? '重新运行' : '运行'}
            </button>
          )}
        </div>
        {item.target && <code style={{ fontSize: 11, color: COLORS.muted }}>{item.target}</code>}
        {opened && runnable && (
          <pre style={codeBlock(320)}>
            {item.code}
          </pre>
        )}
        {opened && !runnable && (
          <div style={{ marginTop: 4, fontSize: 11, color: COLORS.warn }}>
            这条只有一句描述（老数据或没写代码）：让它用 `tester_plan` 把用例代码补上，这一页就能一键跑。
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {section(
        '测试方案',
        <span style={{ fontSize: 11, color: COLORS.muted }}>
          单测 {stats.unit} · 端到端 {stats.e2e} · 可运行 {stats.runnable} · 已执行 {stats.ran}
          {stats.failing ? ` · 失败 ${stats.failing}` : ''}
        </span>,
      )}
      <div style={{ fontSize: 11, color: COLORS.muted, marginBottom: 4 }}>
        每条都是可执行的测试用例代码：「运行」会把它写到条目指定的文件（默认在仓库的 .pro-tester/ 目录下，文件名用条目 id），实际执行一遍，输出归档成证据；要用仓库自己的测试 runner 或 TypeScript 源码，就在条目里显式给 command。
      </div>
      {stats.unit + stats.e2e === 0 && <div style={{ fontSize: 12, color: COLORS.warn, marginBottom: 8 }}>还没记测试方案：这次有 {run.findings.length} 条发现。用 tester_plan 记——带可执行代码，不是描述。</div>}
      {stats.runnable < stats.unit + stats.e2e && (
        <div style={{ fontSize: 11, color: COLORS.warn, marginBottom: 6 }}>
          有 {stats.unit + stats.e2e - stats.runnable} 条还只是描述：它跑不了，也就没法验收——让模型把用例代码补上。
        </div>
      )}
      {note && <div style={{ fontSize: 11, color: noteBad ? COLORS.bad : COLORS.ok, marginBottom: 6 }}>{note}</div>}
      {error && (
        <div style={{ fontSize: 11, color: COLORS.bad, marginBottom: 6, padding: '4px 6px', border: `1px solid ${COLORS.bad}66`, borderRadius: 6 }}>宿主说：{error}</div>
      )}
      {section(`单元测试（${run.plan.unit.length}）`)}
      {run.plan.unit.length === 0 ? <div style={{ color: COLORS.muted, fontSize: 12 }}>还没记：用 tester_plan 补（每条要带可执行代码）。</div> : run.plan.unit.map(card)}
      {section(`端到端（${run.plan.e2e.length}）`)}
      {run.plan.e2e.length === 0 ? <div style={{ color: COLORS.muted, fontSize: 12 }}>还没记：用 tester_plan 补（真链路、真输入、真断言）。</div> : run.plan.e2e.map(card)}
      <div style={{ fontSize: 11, color: COLORS.muted, marginTop: 8 }}>
        每条问题的改法在「发现」页签展开可见（报告里也带）——这一页只放测试方案。
      </div>
    </>
  );
}

/** 「运行」按钮的样式：与发现页的次要按钮同一族（颜色用它自己的强调色）。 */
const smallButtonStyle = { background: 'transparent', border: '1px solid #ffffff33', borderRadius: 6, padding: '2px 8px', fontSize: 11, color: COLORS.muted } as const;
