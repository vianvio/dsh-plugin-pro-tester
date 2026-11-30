/**
 * 「过程」页签：**只有时间线**——发生了什么、按时间铺开；点开一条才看详情。
 *
 * 真反馈：「过程里面就做时间线就可以了，现在的卡片内容作为时间线内容点开的详情即可」。
 * 从前是"探针卡片 + 时间线"两块，它们说的是同一件事的两种切法（同一次派发在卡片上是一张卡、
 * 在时间线上是一条），人得来回对——现在只留时间线这一条时间轴，卡片那一份信息（状态、范围、
 * 命令数、发现数、耗时、子会话、失败原因、这条任务收回来的发现与证据）搬进**展开的详情**里。
 *
 * 详情按事件能对上的对象分三种：
 * * 任务事件（`data.task`）→ 那条任务的全貌 + 它收回来的发现与证据；
 * * 事实采集事件（`data.strategy`）→ 这个方向当次采到的那几条事实（命令 + 输出）；
 * * 其它（分派/说明/开跑）→ `data` 的结构化字段，原样列出来。
 *
 * 时间线是**倒序**（最新在上）：排查时先看"刚才发生了什么"。
 */
import { useState } from 'react';
import { formatMs, tallyLine, taskTally } from '../../domain/run.js';
import { phaseLabel, TASK_LABELS, taskColor } from '../labels.js';
import { chip, Output, section } from '../parts.js';
import { COLORS } from '../theme.js';
import type { Run } from '../types.js';
import type { Task } from '../../domain/types.js';

/** 时间线最多铺多少条：面板是"看现在"，历史归报告。 */
const MAX_EVENTS = 200;

export function ProcessTab({ run, initialOpen }: { run: Run; initialOpen?: number }) {
  // `initialOpen` 给静态渲染（测试、截图）用：默认最新一条也是收着的。
  const [openAt, setOpenAt] = useState<number>(initialOpen ?? -1);
  const events = [...run.events].slice(-MAX_EVENTS).reverse();
  const tasks = new Map(run.tasks.map((task) => [task.id, task]));
  // 结局统计只有一处判据（`taskTally`）：aborted 与 failed 都不会在这里"消失"。
  const tally = taskTally(run.tasks);

  /** 任务详情：把原来那张卡片上的东西原样搬进来（外加它收回来的发现与证据）。 */
  const taskDetail = (task: Task) => {
    const findings = run.findings.filter((finding) => task.findingIds.includes(finding.id));
    const evidence = run.evidence.filter((item) => task.evidenceIds.includes(item.id));
    return (
      <>
        <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, fontSize: 12 }}>{task.label}</span>
          {chip(TASK_LABELS[task.state as keyof typeof TASK_LABELS] ?? task.state, taskColor(task.state, COLORS))}
        </div>
        <div style={{ color: COLORS.muted, fontSize: 11, marginTop: 3 }}>
          {task.area}
          {task.strategyLabel ? ` · 策略：${task.strategyLabel}` : ` · ${task.provider}`} · {task.commandsRun} 条命令 · {task.findingIds.length} 条发现
          {task.endedAt ? ` · ${formatMs(task.endedAt - task.startedAt)}` : ''}
        </div>
        {/* 子会话 id：探针挂了时"去看它自己的日志"要指得出来（模型/桥接拒绝、额度不足只写在那边）。 */}
        {task.childId && (
          <div style={{ fontSize: 11, color: COLORS.muted, marginTop: 3 }}>
            子会话 <code>{task.childId}</code>
          </div>
        )}
        {task.summary && <div style={{ fontSize: 11, marginTop: 4 }}>{task.summary}</div>}
        {task.error && <div style={{ fontSize: 11, marginTop: 4, color: COLORS.bad }}>{task.error}</div>}
        {findings.length > 0 && (
          <div style={{ marginTop: 6, fontSize: 11 }}>
            <div style={{ color: COLORS.muted }}>这次收回来的发现（{findings.length}）</div>
            {findings.map((finding) => (
              <div key={finding.id}>
                «{finding.severity}» {finding.title}
                {finding.where ? ` · ${finding.where}` : ''}
              </div>
            ))}
          </div>
        )}
        {evidence.length > 0 && (
          <div style={{ marginTop: 6, fontSize: 11 }}>
            <div style={{ color: COLORS.muted }}>这次归档的证据（{evidence.length}）</div>
            {evidence.map((item) => (
              <Output key={item.id} evidence={item} />
            ))}
          </div>
        )}
      </>
    );
  };

  /** 事实采集详情：这个方向**当次**采到的那几条事实（命令 + 输出）——它是探针的输入。 */
  const factsDetail = (strategy: string) => {
    const facts = run.evidence.filter((item) => item.source === `facts:${strategy}`);
    return facts.length ? (
      <>
        <div style={{ color: COLORS.muted, fontSize: 11 }}>这次采集到的客观事实（{facts.length} 条）——探针带着它们出发</div>
        {facts.map((item) => (
          <Output key={item.id} evidence={item} />
        ))}
      </>
    ) : (
      <div style={{ color: COLORS.muted, fontSize: 11 }}>这次没有归档事实（0 条）。</div>
    );
  };

  const dataDetail = (data: Record<string, unknown>) => (
    <div style={{ fontSize: 11, color: COLORS.muted }}>
      {Object.entries(data).map(([key, value]) => (
        <div key={key}>
          <code>{key}</code>: {typeof value === 'string' ? value : JSON.stringify(value)}
        </div>
      ))}
    </div>
  );

  const detailOf = (event: Run['events'][number]) => {
    const data = event.data ?? {};
    const taskId = typeof data.task === 'string' ? data.task : '';
    const task = taskId ? tasks.get(taskId) : undefined;
    if (task) return taskDetail(task);
    const strategy = typeof data.strategy === 'string' ? data.strategy : '';
    if (strategy) return factsDetail(strategy);
    return Object.keys(data).length ? dataDetail(data) : <div style={{ color: COLORS.muted, fontSize: 11 }}>这条事件没有额外的结构化字段。</div>;
  };

  return (
    <>
      <div style={{ fontSize: 11, color: COLORS.muted, marginBottom: 6 }}>
        {tallyLine(tally)}
        ——每个探针的状态、命令数、发现、证据都在它那条事件里，点开看详情。
      </div>
      {section(`时间线（${events.length}）`)}
      {events.length === 0 && (
        <div style={{ color: COLORS.muted, fontSize: 12 }}>
          一个探针都没有，时间线也是空的。新建时会<strong>自动开跑</strong>，所以这里空着通常意味着那次分派没成——
          让模型用 <code>tester_dispatch</code> 按模块并行跑一次即可。
        </div>
      )}
      <div className="pt-timeline">{events.map((event, index) => {
        const opened = openAt === event.at;
        return (
          <div key={`${event.at}-${index}`} className="pt-event">
            <button
              type="button"
              onClick={() => setOpenAt(opened ? -1 : event.at)}
              aria-expanded={opened}
              className="pt-event-button"
              style={{ display: 'flex', gap: 6, width: '100%', textAlign: 'left', background: 'transparent', border: 0, color: COLORS.color, cursor: 'pointer', padding: '3px 0', fontSize: 11 }}
            >
              <span style={{ minWidth: 54, color: COLORS.muted }}>{new Date(event.at).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
              <span style={{ minWidth: 52, color: COLORS.accent }}>{phaseLabel(event.phase)}</span>
              <span style={{ flex: 1 }}>{opened ? '▾ ' : '▸ '}{event.message}</span>
            </button>
            {opened && <div className="pt-event-detail">{detailOf(event)}</div>}
          </div>
        );
      })}</div>
    </>
  );
}
