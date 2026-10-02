/**
 * run 的**变更**：事件、任务、证据、发现、方案。所有对 run 的写入都从这里走。
 *
 * 这里只做归档与去重，**不做"采信"**：证据等级由 `domain/evidence.ts` 从证据推。
 * 两个不变量在这里落地：
 *
 * 1. **等级不能被声称抬上去**——子代理没指到证据时自然落成 static；
 * 2. **阶段不能被忘记更新**——每次任务/报告相关的变化都调 `syncPhase`，阶段从状态推。
 */
import { randomUUID } from 'node:crypto';
import { EMPTY_RUN, syncPhase } from '../domain/run.js';
import { evidenceLevelOf, isDecisive, clipOutput } from '../domain/evidence.js';
import {
  MAX_EVENTS, MAX_EVIDENCE,
  type CheckStatus, type Evidence, type Finding, type FindingKind, type Phase, type Run, type RunEvent,
  type Severity, type Task,
} from '../domain/types.js';

const newId = (prefix: string): string => `${prefix}_${randomUUID().slice(0, 8)}`;

/** 建一个新的 run（不落盘；由调用方决定什么时候写）。 */
export function createRun(title: string, scope: Run['scope']): Run {
  return EMPTY_RUN(newId('run'), title, scope);
}

export function pushEvent(run: Run, phase: Phase | 'note', message: string, data?: Record<string, unknown>): Run {
  run.events.push({ at: Date.now(), phase, message, ...(data ? { data } : {}) });
  if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
  run.updatedAt = Date.now();
  return syncPhase(run);
}

/** 把一条原始证据归档进 run，返回它。 */
export function recordEvidence(run: Run, input: { command: string; cwd?: string; exitCode?: number; output: string; source: string }): Evidence {
  const clipped = clipOutput(input.output);
  const evidence: Evidence = {
    id: newId('ev'),
    command: input.command,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
    output: clipped.text,
    ...(clipped.truncated ? { truncated: true } : {}),
    at: Date.now(),
    source: input.source,
  };
  run.evidence.push(evidence);
  if (run.evidence.length > MAX_EVIDENCE) run.evidence.splice(0, run.evidence.length - MAX_EVIDENCE);
  return evidence;
}

export class FindingRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FindingRefused';
  }
}

export interface RecordFindingInput {
  title: string;
  kind: FindingKind;
  severity: Severity;
  area: string;
  where?: string;
  repro?: string[];
  expected?: string;
  observed?: string;
  cause: string;
  fix?: string;
  test?: string;
  source: string;
  /** 原始证据（会被截断后归档，并回填 evidenceIds）。 */
  evidence?: { command?: string; cwd?: string; exitCode?: number; output?: string };
  /** 已经有归档证据时直接引用。 */
  evidenceIds?: string[];
}

/**
 * 记一条发现。
 *
 * 唯一被拒的情况是"什么都没写"——一条没有现象、也没有解释的记录对排查没有任何价值。
 * 去重按 `where + title`：同一个位置的同名发现重复记（模型有时会重述一遍）只保留一条，
 * 但把新证据并进去，这样面板上不会出现两行一模一样的卡片。
 */
export function recordFinding(run: Run, input: RecordFindingInput, now = Date.now()): { finding: Finding; duplicate: boolean } {
  const title = input.title.trim();
  if (!title) throw new FindingRefused('发现必须有标题：一句话说清"哪里、什么现象"。');
  if (!input.cause.trim()) throw new FindingRefused('发现必须写根因（具体到 file:line 与那句判断）。只说现象不叫发现。');

  const evidenceIds = [...(input.evidenceIds ?? [])];
  const inline = input.evidence;
  let inlineArchived: Evidence | undefined;
  // 什么都没跑的"证据"不归档：它只会让面板上多一条空盒子。
  if (inline && ((inline.command ?? '').trim().length > 0 || (inline.output ?? '').trim().length > 0)) {
    inlineArchived = recordEvidence(run, {
      command: inline.command ?? '',
      ...(inline.cwd ? { cwd: inline.cwd } : {}),
      ...(inline.exitCode === undefined ? {} : { exitCode: inline.exitCode }),
      output: inline.output ?? '',
      source: input.source,
    });
    evidenceIds.push(inlineArchived.id);
  }
  // **判据只看证据本身**，不看它这次是新带的还是引用的（并行分派那条路：命令先归档、发现再指过去）。
  const decisive = [inlineArchived, ...evidenceIds.map((id) => run.evidence.find((item) => item.id === id))]
    .find((item): item is Evidence => item !== undefined && isDecisive(item));
  const level = evidenceLevelOf({ executed: decisive !== undefined, command: decisive?.command, output: decisive?.output });

  const existing = run.findings.find((finding) => finding.title === title && finding.where === input.where);
  if (existing) {
    // 重述一遍时把新证据并进去，并**只升级不降级**：先记成"仅静态"、后来真跑过一遍，
    // 那它现在就是已验证的。
    for (const id of evidenceIds) if (!existing.evidenceIds.includes(id)) existing.evidenceIds.push(id);
    if (level === 'verified' && existing.evidenceLevel === 'static') {
      existing.evidenceLevel = 'verified';
      existing.repro = input.repro?.length ? input.repro : existing.repro;
      if (input.observed) existing.observed = input.observed;
      if (input.evidence?.exitCode !== undefined) existing.at = now;
    }
    run.updatedAt = now;
    syncPhase(run);
    return { finding: existing, duplicate: true };
  }

  const finding: Finding = {
    id: newId('f'),
    title,
    kind: input.kind,
    severity: input.severity,
    area: input.area.trim() || '未分类',
    ...(input.where ? { where: input.where } : {}),
    evidenceLevel: level,
    repro: (input.repro ?? []).map((step) => step.trim()).filter(Boolean),
    ...(input.expected ? { expected: input.expected } : {}),
    ...(input.observed ? { observed: input.observed } : {}),
    cause: input.cause.trim(),
    ...(input.fix ? { fix: input.fix } : {}),
    ...(input.test ? { test: input.test } : {}),
    evidenceIds,
    source: input.source,
    at: now,
  };
  run.findings.push(finding);
  run.updatedAt = now;
  syncPhase(run);
  return { finding, duplicate: false };
}

export function startTask(run: Run, input: { label: string; area: string; prompt: string; provider: string; strategy?: string; strategyLabel?: string; checkOf?: string }): Task {
  const task: Task = {
    id: newId('t'),
    label: input.label,
    area: input.area,
    prompt: input.prompt,
    state: 'queued',
    provider: input.provider,
    startedAt: Date.now(),
    ...(input.strategy ? { strategy: input.strategy } : {}),
    ...(input.strategyLabel ? { strategyLabel: input.strategyLabel } : {}),
    ...(input.checkOf ? { checkOf: input.checkOf } : {}),
    findingIds: [],
    evidenceIds: [],
    commandsRun: 0,
  };
  run.tasks.push(task);
  run.updatedAt = Date.now();
  syncPhase(run);
  return task;
}

export function settleTask(run: Run, task: Task, patch: Partial<Task> & { state: Task['state'] }): void {
  Object.assign(task, patch, { endedAt: Date.now() });
  run.updatedAt = Date.now();
  syncPhase(run);
}

/** 报告生成过：阶段因此能推到 `done`（否则阶段条永远停在分派）。 */
export function markReported(run: Run): Run {
  run.reportAt = Date.now();
  return syncPhase(run);
}

/** 把一条复核结果写进待检查清单（复核只回答"还在不在"，不产生新发现）。 */
export function recordCheckResult(run: Run, findingId: string, result: { status: CheckStatus; note?: string; evidenceIds?: string[]; taskId?: string }): void {
  const checklist = (run.checklist ??= {});
  checklist.results = { ...(checklist.results ?? {}) };
  checklist.results[findingId] = {
    status: result.status,
    at: Date.now(),
    ...(result.note ? { note: result.note } : {}),
    ...(result.evidenceIds?.length ? { evidenceIds: result.evidenceIds } : {}),
    ...(result.taskId ? { taskId: result.taskId } : {}),
  };
  checklist.checkedAt = Date.now();
  run.updatedAt = Date.now();
}

/** 从清单里删除（或恢复）若干条目：只动清单，不动发现与证据。 */
export function dismissChecks(run: Run, ids: string[], dismissed = true): void {
  const checklist = (run.checklist ??= {});
  const current = new Set(checklist.dismissed ?? []);
  for (const id of ids) {
    if (dismissed) current.add(id);
    else current.delete(id);
  }
  checklist.dismissed = [...current];
  run.updatedAt = Date.now();
}
