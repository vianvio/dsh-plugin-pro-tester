/**
 * 「过程」页签：并行跑的探针 + 时间线。
 *
 * 这两块放一起，因为它们是同一个问题的两个视角：**现在在跑什么**（探针卡片）与**已经发生了什么**
 * （时间线）。排查时人在这两者之间来回看。
 */
import { formatMs } from '../../domain/run.js';
import { phaseLabel, TASK_LABELS, taskColor } from '../labels.js';
import { chip, section } from '../parts.js';
import { COLORS } from '../theme.js';
import type { Run } from '../types.js';

export function ProcessTab({ run }: { run: Run }) {
  return (
    <>
      {section('探针（并行）')}
      {run.tasks.length === 0 && <div style={{ color: COLORS.muted, fontSize: 12 }}>还没有派探针。让模型用 <code>tester_dispatch</code> 按模块并行跑。</div>}
      {run.tasks.map((task) => (
        <div key={task.id} style={{ border: `1px solid #ffffff1a`, borderRadius: 8, padding: 8, marginBottom: 6, background: '#ffffff08' }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
            <span style={{ fontWeight: 600, fontSize: 12 }}>{task.label}</span>
            <span style={{ flex: 1 }} />
            {chip(TASK_LABELS[task.state] ?? task.state, taskColor(task.state, COLORS))}
          </div>
          <div style={{ color: COLORS.muted, fontSize: 11, marginTop: 3 }}>
            {task.area} · {task.strategyLabel ? `策略：${task.strategyLabel}` : task.provider} · {task.commandsRun} 条命令 · {task.findingIds.length} 条发现
            {task.endedAt ? ` · ${formatMs(task.endedAt - task.startedAt)}` : ''}
          </div>
          {task.summary && <div style={{ fontSize: 11, marginTop: 4 }}>{task.summary}</div>}
          {task.error && <div style={{ fontSize: 11, marginTop: 4, color: COLORS.bad }}>{task.error}</div>}
        </div>
      ))}
      {section('时间线')}
      <div style={{ fontSize: 11, color: COLORS.muted }}>
        {[...run.events]
          .slice(-60)
          .reverse()
          .map((event, index) => (
            <div key={index} style={{ display: 'flex', gap: 6, padding: '2px 0' }}>
              <span style={{ minWidth: 54, color: '#ffffff55' }}>{new Date(event.at).toISOString().slice(11, 19)}</span>
              <span style={{ minWidth: 52, color: COLORS.accent }}>{phaseLabel(event.phase)}</span>
              <span style={{ flex: 1 }}>{event.message}</span>
            </div>
          ))}
      </div>
    </>
  );
}
