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
import { salvageStructured } from './salvage.js';
import type { DispatchDeps, DispatchTaskInput } from './seam.js';
import type { Finding, Run } from '../domain/types.js';

/** 等它把结果写出来的上限（分钟级任务里的一轮追问，通常远快于此）。 */
const DRAFT_TIMEOUT_MS = 8 * 60 * 1000;

export interface ReusedResult {
  structured?: unknown;
  output?: string;
  /** 命中的是哪条名册项（留痕用）。 */
  childId: string;
  draftPath: string;
}

/**
 * 试着复用：命中名册 → 投追问 → 等结果文件 → 解析。
 *
 * 解析失败（文件里不是合法 JSON）**也算失败**：宁可新起一个，也不要把半截东西喂进回收链路。
 */
export async function runViaReuse(deps: DispatchDeps, task: DispatchTaskInput, key: ReuseKey): Promise<ReusedResult | undefined> {
  const reuse = deps.reuse;
  if (!reuse?.enabled) return undefined;
  const kept = reuse.take(key.key);
  if (!kept) return undefined;

  const draftPath = turnDraftPath(deps.run.id, `turn-${task.label.slice(0, 24).replace(/[^\w\u4e00-\u9fff-]/g, '_')}-${Date.now().toString(36)}`);
  const text = followupText({
    kind: key.kind,
    taskLabel: task.label,
    draftPath,
    ...(deps.targets?.trim() ? { delta: deps.targets.trim() } : {}),
    ...(key.kind === 'check' ? { previous: previousVerdictOf(deps.run, task.checkOf) } : { previousFindings: previousTitlesOf(deps.run, task.strategy) }),
  });
  const sent = await reuse.followup(kept.childId, text);
  if (!sent.ok) {
    (deps.logWarn ?? deps.log)?.(`复用失败（追问没投出去）：${sent.error ?? ''}——这次新起一个`, { task: task.label, childId: kept.childId });
    return undefined;
  }
  deps.log?.('复用同一个子代理：已投追问', { task: task.label, childId: kept.childId });

  const draft = await reuse.awaitDraft(draftPath, Date.now(), DRAFT_TIMEOUT_MS);
  if (!draft?.trim()) {
    (deps.logWarn ?? deps.log)?.('复用失败（等不到结果文件）——这次新起一个', { task: task.label, childId: kept.childId });
    return undefined;
  }
  const parsed = parseDraft(draft);
  if (parsed === undefined) {
    (deps.logWarn ?? deps.log)?.('复用失败（结果文件不是合法 JSON）——这次新起一个', { task: task.label });
    return undefined;
  }
  return { structured: parsed, output: draft, childId: kept.childId, draftPath };
}

/** 结果文件里可能是纯 JSON，也可能是"叙述 + JSON"（与探针那条路同一套捞回判据）。 */
function parseDraft(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return salvageStructured(text, 'probe') ?? undefined;
  }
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
