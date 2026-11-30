/**
 * 把子代理回的结构化结果**并进 run**。
 *
 * 这里是"等级不能被声称抬上去"最要紧的一步：子代理说"我跑了"不算数，只有它的 `commandsRun`
 * 真的带着命令与输出、并且这条发现指到了其中一条，才可能落成"已验证"；没指到（或指了不存在的
 * 序号）就落成"仅静态"——`recordFinding` 的判据会自动做出这个决定，这里不替它开口子。
 */
import { recordCheckResult, recordEvidence, recordFinding, pushEvent, type RecordFindingInput } from '../persistence/mutations.js';
import { createGitIgnoreChecker, type GitIgnoreChecker } from '../analysis/gitignore.js';
import { verifyFindingLocation } from '../analysis/location-gate.js';
import { normalizeCase } from '../domain/case.js';
import { checkStatusLabel } from '../domain/checklist.js';
import { parseWhereLocation } from '../domain/finding.js';
import { sessionIdForRun } from '../domain/run-session.js';
import { CHECK_VERDICTS, FINDING_KINDS, SEVERITIES, type CheckStatus, type Finding, type FindingKind, type Run, type Severity, type Task } from '../domain/types.js';

export interface IngestFindingOptions {
  /** 可选会话归属校验（工具入口必传，保证跨会话写入被拒绝）。 */
  sessionId?: string;
  /** 批量回收时复用同一个 `.gitignore` 检查器，避免逐条起 git 子进程。 */
  ignoreChecker?: GitIgnoreChecker;
  /** 批量回收时复用已读文件的行数缓存。 */
  lineCountCache?: Map<string, number>;
  /** 附在时间线事件上的任务 id。 */
  taskId?: string;
}

/**
 * 发现入库的**唯一统一用例入口**（`dispatch/absorb.ts` 与 `tools/finding.ts` 共用）：
 * 会话归属校验 → `.gitignore` 忽略路径降级闸门 → `location-gate` 确定性核验（fail-open） → `recordFinding`。
 */
export function ingestFinding(
  run: Run,
  input: RecordFindingInput,
  options: IngestFindingOptions = {},
): { finding: Finding; duplicate: boolean; forceStaticReason?: string; gateNotes: string[] } {
  if (options.sessionId !== undefined) sessionIdForRun(run, options.sessionId);
  const repoRoot = run.scope.repo ?? run.scope.targets?.[0]?.repo;
  const where = input.where;
  const loc = parseWhereLocation(where);
  let forceStaticReason = input.forceStaticReason;
  if (!forceStaticReason && repoRoot && loc) {
    const checker = options.ignoreChecker ?? createGitIgnoreChecker(repoRoot);
    if (checker.isIgnored(loc.file)) {
      forceStaticReason = `锚点 ${where} 位于 .gitignore 忽略路径，不能作为被测代码的已验证证据`;
    }
  }
  const locationCheck = verifyFindingLocation(repoRoot, where, undefined, options.lineCountCache);
  const mergedNotes = [...new Set([...(input.gateNotes ?? []), ...locationCheck.notes])];
  const { finding, duplicate } = recordFinding(run, {
    ...input,
    ...(forceStaticReason ? { forceStaticReason } : {}),
    ...(mergedNotes.length ? { gateNotes: mergedNotes } : {}),
  });
  const meta = { ...(options.taskId ? { task: options.taskId } : {}), finding: finding.id, ...(where ? { where } : {}) };
  if (forceStaticReason) {
    pushEvent(run, 'note', `发现「${finding.title}」已降级为仅静态：${forceStaticReason}`, meta);
  }
  if (locationCheck.notes.length) {
    pushEvent(run, 'note', `确定性闸门提示（${finding.title}）：${locationCheck.notes.join('；')}`, meta);
  }
  return { finding, duplicate, ...(forceStaticReason ? { forceStaticReason } : {}), gateNotes: locationCheck.notes };
}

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

  const evidenceIds = archiveCommands(run, task, commands);
  task.commandsRun = countCommands(commands);

  const findings = Array.isArray(payload.findings) ? payload.findings : [];
  const findingIds: string[] = [];
  const repoRoot = run.scope.repo ?? run.scope.targets?.[0]?.repo;
  // 整批发现共用 1 个 `.gitignore` 检查器并先批量 filterPaths，彻底消除 N 次 git 子进程调用。
  const ignoreChecker = repoRoot ? createGitIgnoreChecker(repoRoot) : undefined;
  if (ignoreChecker) {
    const batchFiles = findings
      .map((entry) => (entry && typeof entry === 'object' ? parseWhereLocation(typeof (entry as Record<string, unknown>).where === 'string' ? (entry as Record<string, unknown>).where as string : undefined)?.file : undefined))
      .filter((file): file is string => Boolean(file));
    if (batchFiles.length) ignoreChecker.filterPaths(batchFiles);
  }
  const lineCountCache = new Map<string, number>();
  /** 被拒绝的那些（缺标题/缺根因）：**条数与原因都要说出来**——见下面的留痕。 */
  const refused: string[] = [];
  for (const entry of findings) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const kind = FINDING_KINDS.includes(record.kind as FindingKind) ? (record.kind as FindingKind) : 'risk';
    const severity = SEVERITIES.includes(record.severity as Severity) ? (record.severity as Severity) : 'minor';
    const index = typeof record.evidenceIndex === 'number' ? record.evidenceIndex : -1;
    const pointed = index >= 0 && index < evidenceIds.length ? evidenceIds[index] : undefined;
    const own = pointed ? [pointed] : [];
    const observed = typeof record.observed === 'string' ? record.observed : undefined;
    const where = typeof record.where === 'string' ? record.where : undefined;
    const item = normalizeCase(record.case);
    try {
      const { finding } = ingestFinding(
        run,
        {
          title: typeof record.title === 'string' ? record.title : '',
          kind,
          severity,
          area: typeof record.area === 'string' ? record.area : task.area,
          ...(where ? { where } : {}),
          repro: Array.isArray(record.repro) ? record.repro.filter((step): step is string => typeof step === 'string') : [],
          ...(typeof record.expected === 'string' ? { expected: record.expected } : {}),
          ...(observed ? { observed } : {}),
          cause: typeof record.cause === 'string' ? record.cause : '',
          ...(typeof record.fix === 'string' ? { fix: record.fix } : {}),
          ...(typeof record.test === 'string' ? { test: record.test } : {}),
          ...(item ? { case: item } : {}),
          evidenceIds: own,
          source: task.id,
        },
        { ignoreChecker, lineCountCache, taskId: task.id },
      );
      if (!findingIds.includes(finding.id)) findingIds.push(finding.id);
      if (!task.findingIds.includes(finding.id)) task.findingIds.push(finding.id);
    } catch (error) {
      // 一条不合规的发现不该毁掉整个任务：它的其它发现照收，这一条留痕。
      // **原因照原文带出来**（`FindingRefused` 说的是"缺标题"还是"缺根因"——两种要通过的东西不同），
      // 从前这里写死一句"缺标题或根因"，于是模型拿着这句去补，补错了那一项还是过不去。
      const reason = error instanceof Error ? error.message : String(error);
      refused.push(`第 ${refused.length + 1} 条：${reason}`);
      pushEvent(run, 'note', `子代理 ${task.label} 报了一条无法归档的发现：${reason}`, { task: task.id, title: typeof record.title === 'string' ? record.title : undefined });
    }
  }
  if (refused.length) {
    // 汇总一句放在最后：一条条看容易漏掉"这轮一共被拒了几条"——被拒的发现不该悄悄消失。
    pushEvent(run, 'note', `${task.label} 这一轮有 ${refused.length} 条发现没能归档（一共报了 ${findings.length} 条），上面每条都留了原因`, {
      task: task.id,
      refused: refused.length,
      reported: findings.length,
    });
  }
  return { findingIds, ...(summary ? { summary } : {}) };
}

/**
 * 把子代理自报的命令归档成证据，返回**与它自报顺序一一对应**的下标表。
 *
 * 两条路（探针 / 复核）共用这一份：从前是一模一样的 18 行各写一遍，改一处漏一处。
 * 返回的是"按下标的证据 id"而不是"有效证据的列表"，因为发现是用 `evidenceIndex` 指过来的——
 * 下标必须对得上，否则它会指到别人的证据上（或落空，被降级成"仅静态"）。
 */
function archiveCommands(run: Run, task: Task, commands: unknown[]): (string | undefined)[] {
  const byIndex: (string | undefined)[] = [];
  for (const entry of commands) {
    const record = entry && typeof entry === 'object' ? (entry as { command?: unknown; output?: unknown; exitCode?: unknown }) : undefined;
    const command = typeof record?.command === 'string' ? record.command.trim() : '';
    const output = typeof record?.output === 'string' ? record.output : '';
    // 空记录（没命令也没输出）照样占一个下标：占位是 `undefined`，不是"跳过"。
    if (!command && !output) {
      byIndex.push(undefined);
      continue;
    }
    const evidence = recordEvidence(run, {
      command,
      output,
      ...(typeof record?.exitCode === 'number' ? { exitCode: record.exitCode } : {}),
      source: task.id,
    });
    byIndex.push(evidence.id);
    task.evidenceIds.push(evidence.id);
  }
  return byIndex;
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
  // 复核结论只挂**真的归档成功**的那些证据（占位不算）。
  const evidenceIds = archiveCommands(run, task, commands).filter((id): id is string => id !== undefined);
  task.commandsRun = countCommands(commands);

  // 四种结论都收：obsolete（场景已变）也是"验过了"，只是结论是"原判据不存在"（见 dispatch/check.ts）。
  // 认不出来的值落到 `unclear`（"复核者拿不准"）——与 `dispatch/check.ts` 的封闭契约一致：
  // 契约里 status 是必填枚举，能走到这里说明模型给了个契约外的词，如实记成"说不清"而不是猜一个。
  const status: CheckStatus = (CHECK_VERDICTS as readonly unknown[]).includes(payload.status) ? (payload.status as CheckStatus) : 'unclear';
  const note = typeof payload.note === 'string' ? payload.note.slice(0, 400) : undefined;
  if (typeof payload.findingId === 'string' && payload.findingId !== task.checkOf) {
    pushEvent(run, 'note', `复核任务「${task.label}」回的 findingId 与它负责的那条对不上，按它负责的那条记录`, { task: task.id });
  }
  if (task.checkOf) recordCheckResult(run, task.checkOf, { status, ...(note ? { note } : {}), evidenceIds, taskId: task.id });

  // 标签**不在这里抄第二份**（从前这里是一串三元表达式，与 `checkStatusLabel` 的表并列）：
  // 状态名只有一个来源，加一个状态时不会出现"卡片上叫 A、摘要里叫 B"。
  return { findingIds: [], summary: `${checkStatusLabel(status)}${note ? `：${note}` : ''}` };
}

/**
 * 自报的命令条数：**只数真的带了命令的记录**。
 *
 * 空占位（没命令也没输出）是契约里常见的填充，它不是"跑过的命令"。从前按数组长度算，
 * 报告抬头那句"累计执行 N 条命令"会被 10 条空占位抬到 10，而证据附录里 0 条——数字必须能被别人复算。
 */
function countCommands(commands: unknown[]): number {
  let count = 0;
  for (const entry of commands) {
    const record = entry && typeof entry === 'object' ? (entry as { command?: unknown }) : undefined;
    if (typeof record?.command === 'string' && record.command.trim()) count += 1;
  }
  return count;
}
