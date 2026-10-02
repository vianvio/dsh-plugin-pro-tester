/**
 * 把子代理回的结构化结果**并进 run**。
 *
 * 这里是"等级不能被声称抬上去"最要紧的一步：子代理说"我跑了"不算数，只有它的 `commandsRun`
 * 真的带着命令与输出、并且这条发现指到了其中一条，才可能落成"已验证"；没指到（或指了不存在的
 * 序号）就落成"仅静态"——`recordFinding` 的判据会自动做出这个决定，这里不替它开口子。
 */
import { recordCheckResult, recordEvidence, recordFinding, pushEvent } from '../persistence/mutations.js';
import { FINDING_KINDS, SEVERITIES, type CheckStatus, type FindingKind, type Run, type Severity, type Task } from '../domain/types.js';

/** 子代理自由文本（没有结构化回传时的兜底：留一句摘要，状态记 failed）。 */
export function extractText(output: unknown): string {
  if (!Array.isArray(output)) return '';
  return output
    .map((block) => (block && typeof block === 'object' && (block as { type?: string }).type === 'text' ? String((block as { text?: unknown }).text ?? '') : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

/** 证据优先：先收证据，再把发现指过去。 */
export function absorbChildResult(run: Run, task: Task, structured: unknown): { findingIds: string[]; summary?: string } {  const payload = (structured ?? {}) as {
    summary?: unknown;
    commandsRun?: unknown;
    findings?: unknown;
  };
  const summary = typeof payload.summary === 'string' ? payload.summary.slice(0, 400) : undefined;
  const commands = Array.isArray(payload.commandsRun) ? payload.commandsRun : [];

  const evidenceIds: string[] = [];
  for (const entry of commands) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { command?: unknown; output?: unknown; exitCode?: unknown };
    const command = typeof record.command === 'string' ? record.command.trim() : '';
    const output = typeof record.output === 'string' ? record.output : '';
    if (!command && !output) continue;
    const evidence = recordEvidence(run, {
      command,
      output,
      ...(typeof record.exitCode === 'number' ? { exitCode: record.exitCode } : {}),
      source: task.id,
    });
    evidenceIds.push(evidence.id);
    task.evidenceIds.push(evidence.id);
  }
  task.commandsRun = commands.length;

  const findings = Array.isArray(payload.findings) ? payload.findings : [];
  const findingIds: string[] = [];
  for (const entry of findings) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const kind = FINDING_KINDS.includes(record.kind as FindingKind) ? (record.kind as FindingKind) : 'risk';
    const severity = SEVERITIES.includes(record.severity as Severity) ? (record.severity as Severity) : 'minor';
    const index = typeof record.evidenceIndex === 'number' ? record.evidenceIndex : -1;
    const own = index >= 0 && index < evidenceIds.length ? [evidenceIds[index]!] : [];
    const observed = typeof record.observed === 'string' ? record.observed : undefined;
    try {
      const { finding } = recordFinding(run, {
        title: typeof record.title === 'string' ? record.title : '',
        kind,
        severity,
        area: typeof record.area === 'string' ? record.area : task.area,
        ...(typeof record.where === 'string' ? { where: record.where } : {}),
        repro: Array.isArray(record.repro) ? record.repro.filter((step): step is string => typeof step === 'string') : [],
        ...(typeof record.expected === 'string' ? { expected: record.expected } : {}),
        ...(observed ? { observed } : {}),
        cause: typeof record.cause === 'string' ? record.cause : '',
        ...(typeof record.fix === 'string' ? { fix: record.fix } : {}),
        ...(typeof record.test === 'string' ? { test: record.test } : {}),
        evidenceIds: own,
        source: task.id,
      });
      if (!findingIds.includes(finding.id)) findingIds.push(finding.id);
      if (!task.findingIds.includes(finding.id)) task.findingIds.push(finding.id);
    } catch {
      // 一条不合规的发现不该毁掉整个任务：它的其它发现照收，这一条留痕。
      pushEvent(run, 'note', `子代理 ${task.label} 报了一条无法归档的发现（缺标题或根因）`, { task: task.id });
    }
  }
  return { findingIds, ...(summary ? { summary } : {}) };
}

/**
 * 回收**复核任务**的结果：只写待检查清单，**不产生发现**。
 *
 * 三条防线保证"复核不提新问题"：
 * * 契约本身没有 findings 字段（schema 里 additionalProperties: false）；
 * * 这里只把 commandsRun 归档成证据、把 status 写进 checklist；
 * * 模型把 findingId 写错也按它负责的那条记录（并留一条事件），不让它影响别的条目。
 */
export function absorbCheckResult(run: Run, task: Task, structured: unknown): { findingIds: string[]; summary?: string } {
  const payload = (structured ?? {}) as { findingId?: unknown; status?: unknown; note?: unknown; commandsRun?: unknown };
  const commands = Array.isArray(payload.commandsRun) ? payload.commandsRun : [];
  const evidenceIds: string[] = [];
  for (const entry of commands) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { command?: unknown; output?: unknown; exitCode?: unknown };
    const command = typeof record.command === 'string' ? record.command.trim() : '';
    const output = typeof record.output === 'string' ? record.output : '';
    if (!command && !output) continue;
    const evidence = recordEvidence(run, {
      command,
      output,
      ...(typeof record.exitCode === 'number' ? { exitCode: record.exitCode } : {}),
      source: task.id,
    });
    evidenceIds.push(evidence.id);
    task.evidenceIds.push(evidence.id);
  }
  task.commandsRun = commands.length;

  const status: CheckStatus = (['fixed', 'unfixed', 'unclear'] as const).includes(payload.status as CheckStatus) ? (payload.status as CheckStatus) : 'unclear';
  const note = typeof payload.note === 'string' ? payload.note.slice(0, 400) : undefined;
  if (typeof payload.findingId === 'string' && payload.findingId !== task.checkOf) {
    pushEvent(run, 'note', `复核任务「${task.label}」回的 findingId 与它负责的那条对不上，按它负责的那条记录`, { task: task.id });
  }
  if (task.checkOf) recordCheckResult(run, task.checkOf, { status, ...(note ? { note } : {}), evidenceIds, taskId: task.id });

  const label = status === 'fixed' ? '已修复' : status === 'unfixed' ? '仍未修复' : '说不清';
  return { findingIds: [], summary: `${label}${note ? `：${note}` : ''}` };
}
