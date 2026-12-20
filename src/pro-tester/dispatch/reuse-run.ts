/**
 * 分派侧的**复用分支**：这个任务能不能接着上次那个子代理说，而不是重新起一个。
 *
 * 为什么单独成文件：`worker.ts` 已经贴着文件预算，而这段有自己的三条判断
 * （能不能复用 / 追问投不投得出去 / 结果文件等不等得到），挤在 `runOne` 里会把它撑成两件事。
 *
 * 顺序是刻意的：**先追问，再等结果文件，任何一步不成立就返回 `undefined` 让调用方新起一个**——
 * 复用是优化，不是正确性的前提。等结果用文件而不是 result 句柄，原因见 `host/reuse.ts` 的文件头
 * （续话式孩子只回 `{childId, messageId}`，它的产出只落在它自己的回合里）。
 */
import { followupText, turnDraftPath, type ReuseKey } from '../domain/reuse.js';
import { parseContractFile } from './salvage.js';
import type { DispatchDeps, DispatchTaskInput } from './seam.js';
import type { Finding, Run } from '../domain/types.js';

/** 复用追问等结果文件的默认上限（与一次性探针总上限对齐，可由 `deps.probeTimeoutMs` 覆盖）。 */
const DRAFT_TIMEOUT_MS = 30 * 60 * 1000;

export interface ReusedResult {
  structured?: unknown;
  output?: string;
  /** 命中的是哪条名册项（留痕用）。 */
  childId: string;
  draftPath: string;
}

/**
 * 试着复用：命中名册 → 采样 since → 投追问 → 等结果文件 → 统一契约解析。
 *
 * 任一步失败即从名册摘除并 drain 失效常驻孩子，回落新起，绝不反复撞同一个坏句柄。
 */
export async function runViaReuse(deps: DispatchDeps, task: DispatchTaskInput, key: ReuseKey): Promise<ReusedResult | undefined> {
  const reuse = deps.reuse;
  if (!reuse?.enabled) return undefined;
  const kept = reuse.take(key.key, deps.parent);
  if (!kept) return undefined;

  const draftPath = turnDraftPath(deps.run.id, `turn-${task.label.slice(0, 24).replace(/[^\w\u4e00-\u9fff-]/g, '_')}-${Date.now().toString(36)}`);
  const text = followupText({
    kind: key.kind,
    taskLabel: task.label,
    draftPath,
    ...(deps.targets?.trim() ? { delta: deps.targets.trim() } : {}),
    ...(key.kind === 'check' ? { previous: previousVerdictOf(deps.run, task.checkOf) } : { previousFindings: previousTitlesOf(deps.run, task.strategy) }),
  });
  // 在投追问**之前**采样 since：避免同步或极快写出草稿时 mtime 早于 since 被判陈旧。
  const since = Date.now();
  const sent = await reuse.followup(kept.childId, text);
  if (deps.signal.aborted) return undefined;
  if (!sent.ok) {
    (deps.logWarn ?? deps.log)?.(`复用失败（追问没投出去）：${sent.error ?? ''}——已摘除并改新起`, { task: task.label, childId: kept.childId });
    await reuse.evict?.(key.key, deps.parent);
    return undefined;
  }
  deps.log?.('复用同一个子代理：已投追问', { task: task.label, childId: kept.childId });

  const draftTimeoutMs = deps.probeTimeoutMs && deps.probeTimeoutMs > 0 ? deps.probeTimeoutMs : DRAFT_TIMEOUT_MS;
  const draft = await reuse.awaitDraft(draftPath, since, draftTimeoutMs, deps.run);
  if (deps.signal.aborted && !draft?.trim()) return undefined;
  if (!draft?.trim()) {
    (deps.logWarn ?? deps.log)?.('复用失败（等不到结果文件）——已摘除并改新起', { task: task.label, childId: kept.childId });
    await reuse.evict?.(key.key, deps.parent);
    return undefined;
  }
  const parsed = parseContractFile(draft, key.kind === 'check' ? 'check' : 'probe');
  if (parsed === undefined) {
    (deps.logWarn ?? deps.log)?.('复用失败（结果文件不是合法契约 JSON）——已摘除并改新起', { task: task.label, childId: kept.childId });
    await reuse.evict?.(key.key, deps.parent);
    return undefined;
  }
  return { structured: parsed, output: draft, childId: kept.childId, draftPath };
}

/** 上次这个方向报过哪些发现（让它别重复报，也提醒它哪些可能已经变了）。 */
function previousTitlesOf(run: Run, strategy?: string): string[] {
  if (!strategy) return [];
  const taskIds = new Set(run.tasks.filter((task) => task.strategy === strategy).map((task) => task.id));
  return run.findings.filter((finding) => taskIds.has(finding.source)).map((finding: Finding) => finding.title).slice(-12);
}

/** 上次这条发现的复核结论（复核专用：正文里要显式对比）。 */
function previousVerdictOf(run: Run, findingId?: string): string | undefined {
  if (!findingId) return undefined;
  const result = run.checklist?.results?.[findingId];
  if (!result) return undefined;
  return `${result.status}${result.note ? `（${result.note}）` : ''}`;
}
