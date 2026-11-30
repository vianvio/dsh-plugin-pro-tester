/**
 * run 的**变更**：事件、任务、证据、发现、方案。所有对 run 的写入都从这里走。
 *
 * 这里只做归档与去重，**不做"采信"**：证据等级由 `domain/evidence.ts` 从证据推。
 * 两个不变量在这里落地：
 *
 * 1. **等级不能被声称抬上去**——子代理没指到证据时自然落成 static；
 * 2. **阶段不能被忘记更新**——每次任务/报告相关的变化都调 `syncPhase`，阶段从状态推。
 *
 * 时间线（`pushEvent`）与证据驱逐策略（`evictEvidence`）各自成文件（文件预算 500 行，但它们各是一件事）；
 * `pushEvent` 在这里 re-export，调用方不用改 import 路径。
 */
import { randomUUID } from 'node:crypto';
import { parseWhereLocation } from '../domain/finding.js';
import { redactSecrets } from '../domain/redact.js';
import { EMPTY_RUN, isTaskActive, syncPhase } from '../domain/run.js';
import { evidenceLevelOf, evidenceStrengthOf, isDecisive, clipOutput } from '../domain/evidence.js';
import { mergeCase, normalizeCase } from '../domain/case.js';
import { evictEvidence } from './evict.js';
import {
  type CheckStatus, type Evidence, type Finding, type FindingKind, type Run,
  type Severity, type Task, type TestCase,
} from '../domain/types.js';

export { pushEvent } from './events.js';
// 报告交付在 run 上留下的状态（`reportPath` / `reportWrittenAt` / `reportAt`）：**语义不同、入口不同**，
// 所以实现搬到 `report-state.ts`；这里 re-export，既有 import 路径不用改。
export { markReported, rememberReport } from './report-state.js';

const newId = (prefix: string): string => `${prefix}_${randomUUID().slice(0, 8)}`;

/** 建一个新的 run（不落盘；由调用方决定什么时候写）。 */
export function createRun(title: string, scope: Run['scope']): Run {
  return EMPTY_RUN(newId('run'), title, scope);
}

/** 把一条原始证据归档进 run，返回它。 */
export function recordEvidence(run: Run, input: { command: string; cwd?: string; exitCode?: number; output: string; source: string }): Evidence {
  // **在入口抹掉密钥**：证据会进面板、进导出的报告、被别人复制转发（真发现：`Authorization: Bearer …`
  // 原样存进了 run）。归档处只有这一个入口，抹在这里就覆盖了后面所有出口。
  const clipped = clipOutput(redactSecrets(input.output));
  const evidence: Evidence = {
    id: newId('ev'),
    command: redactSecrets(input.command),
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
    output: clipped.text,
    ...(clipped.truncated ? { truncated: true } : {}),
    at: Date.now(),
    source: input.source,
  };
  run.evidence.push(evidence);
  evictEvidence(run);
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
  /**
   * 这条发现的**可执行用例**（代码 + 落点 + 命令）。给不出用例的发现照样收——
   * 但面板与报告会把它标成「无用例」，让"只有一句话"看得见。
   */
  case?: TestCase;
  source: string;
  /** 原始证据（会被截断后归档，并回填 evidenceIds）。 */
  evidence?: { command?: string; cwd?: string; exitCode?: number; output?: string };
  /** 已经有归档证据时直接引用。 */
  evidenceIds?: string[];
  /** 宿主证据闸门强制降级为仅静态的原因（例如锚点在 `.gitignore` 忽略路径上）。 */
  forceStaticReason?: string;
  /** 宿主确定性闸门的核验备注（fail-open 不删发现）。 */
  gateNotes?: string[];
}

const STRENGTH_RANK = { static: 0, observed: 1, reproduced: 2 } as const;

/** 同文件相近行号（默认 ±15 行）的发现互相建立关联，便于跨探针去重与聚合查看。 */
function linkNearbyFindings(run: Run, finding: Finding, lineWindow = 15): void {
  const loc = parseWhereLocation(finding.where);
  if (!loc) return;
  for (const other of run.findings) {
    if (other.id === finding.id) continue;
    const otherLoc = parseWhereLocation(other.where);
    if (!otherLoc || otherLoc.file !== loc.file) continue;
    if (loc.line !== undefined && otherLoc.line !== undefined && Math.abs(loc.line - otherLoc.line) > lineWindow) continue;
    if (!finding.relatedFindingIds) finding.relatedFindingIds = [];
    if (!finding.relatedFindingIds.includes(other.id)) finding.relatedFindingIds.push(other.id);
    if (!other.relatedFindingIds) other.relatedFindingIds = [];
    if (!other.relatedFindingIds.includes(finding.id)) other.relatedFindingIds.push(finding.id);
  }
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
  // 但若宿主证据闸门已判定证据不合格（如锚在 `.gitignore` 忽略路径），则强制降级为 `static`。
  const decisive = input.forceStaticReason
    ? undefined
    : [inlineArchived, ...evidenceIds.map((id) => run.evidence.find((item) => item.id === id))]
        .find((item): item is Evidence => item !== undefined && isDecisive(item));
  const level = evidenceLevelOf({ executed: decisive !== undefined, command: decisive?.command, output: decisive?.output });
  const strength = evidenceStrengthOf({ executed: decisive !== undefined, command: decisive?.command, output: decisive?.output });
  const gateNotes = [...new Set([...(input.forceStaticReason ? [input.forceStaticReason] : []), ...(input.gateNotes ?? [])].map((s) => s.trim()).filter(Boolean))];

  const rawCase = normalizeCase(input.case);
  const item = rawCase
    ? {
        ...rawCase,
        code: redactSecrets(rawCase.code),
        ...(rawCase.command ? { command: redactSecrets(rawCase.command) } : {}),
      }
    : undefined;
  const safeTitle = redactSecrets(title);
  const safeRepro = (input.repro ?? []).map((step) => redactSecrets(step.trim())).filter(Boolean);
  const safeExpected = input.expected ? redactSecrets(input.expected) : undefined;
  const safeObserved = input.observed ? redactSecrets(input.observed) : undefined;
  const safeCause = redactSecrets(input.cause.trim());
  const safeFix = input.fix ? redactSecrets(input.fix) : undefined;
  const safeTest = input.test ? redactSecrets(input.test) : undefined;
  const existing = run.findings.find((finding) => finding.title === safeTitle && finding.where === input.where);
  if (existing) {
    for (const id of evidenceIds) if (!existing.evidenceIds.includes(id)) existing.evidenceIds.push(id);
    if (item) existing.case = mergeCase(existing.case, item);
    if (level === 'verified' && existing.evidenceLevel === 'static') {
      existing.evidenceLevel = 'verified';
      existing.repro = safeRepro.length ? safeRepro : existing.repro;
      if (safeObserved) existing.observed = safeObserved;
      if (input.evidence?.exitCode !== undefined) existing.at = now;
    }
    if (!existing.evidenceStrength || STRENGTH_RANK[strength] > STRENGTH_RANK[existing.evidenceStrength]) {
      existing.evidenceStrength = strength;
    }
    if (gateNotes.length) {
      existing.gateNotes = [...new Set([...(existing.gateNotes ?? []), ...gateNotes])];
    }
    run.updatedAt = now;
    syncPhase(run);
    return { finding: existing, duplicate: true };
  }

  const finding: Finding = {
    id: newId('f'),
    title: safeTitle,
    kind: input.kind,
    severity: input.severity,
    area: redactSecrets(input.area.trim() || '未分类'),
    ...(input.where ? { where: input.where } : {}),
    evidenceLevel: level,
    evidenceStrength: strength,
    ...(gateNotes.length ? { gateNotes } : {}),
    repro: safeRepro,
    ...(safeExpected ? { expected: safeExpected } : {}),
    ...(safeObserved ? { observed: safeObserved } : {}),
    cause: safeCause,
    ...(safeFix ? { fix: safeFix } : {}),
    ...(safeTest ? { test: safeTest } : {}),
    ...(item ? { case: item } : {}),
    evidenceIds,
    source: input.source,
    at: now,
  };
  linkNearbyFindings(run, finding);
  run.findings.push(finding);
  run.updatedAt = now;
  syncPhase(run);
  return { finding, duplicate: false };
}

export function startTask(run: Run, input: { label: string; area: string; prompt: string; provider: string; strategy?: string; strategyLabel?: string; checkOf?: string; resultFilePath?: string }): Task {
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
    ...(input.resultFilePath ? { resultFilePath: input.resultFilePath } : {}),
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

/** 宿主重载后残留的探针：上一进程里的"在跑/排队"不可能还在跑。 */
export const ORPHAN_REASON = '这次分派在宿主重启/重载时断了：这个探针的结果没有回来。可以重跑这个方向（面板上的「重跑」）。';

/**
 * 把上一进程留下的"在跑/排队"任务**如实标成失败**，返回改了几条。
 *
 * 什么时候用：宿主刚启动（`host/install.ts`）。存下来的 run 里还有 running/queued，只有一个可能——
 * 那个进程已经不在了。不清理的后果正是用户看到的那一幕：面板永远显示"跑着"，而探针早就没了。
 * （活着的分派不会经过这里：它有一份自己的内存对象，不靠读盘来知道"我在跑什么"。）
 */
export function settleOrphans(run: Run, reason = ORPHAN_REASON): number {
  const orphans = run.tasks.filter(isTaskActive);
  for (const task of orphans) settleTask(run, task, { state: 'failed', error: reason });
  return orphans.length;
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

/** 清除一条待检查项的复核/归宿结论（恢复为「待检查」open，不动发现与证据）。 */
export function clearCheckResult(run: Run, findingId: string): boolean {
  const results = run.checklist?.results;
  if (!results || !(findingId in results)) return false;
  const next = { ...results };
  delete next[findingId];
  run.checklist!.results = next;
  run.updatedAt = Date.now();
  return true;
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
