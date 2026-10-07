/**
 * run 的两个旁路文件：**证据输出**与**探针提示词**，都是 append-only JSONL。
 *
 * 主体（快照/增量）里这两个字段被置空，读写都由这里负责：
 *
 * * `append(run)`：把这次新增的追加进去（只追加没写过的 id）；
 * * `hydrate(run)`：读盘后按 id 填回；
 * * `clear()`：清空 run 时删掉（删不掉只留痕，不影响清空本身）。
 *
 * 单独一个文件：`run-store.ts` 顶着 260 行预算，而这段"旁路读写"与增量日志是两件事。
 */
import type { Run } from '../domain/types.js';
import { appendEvidence, clearEvidence, evidencePathOf, hydrateEvidence } from './evidence-file.js';
import { appendPrompts, clearPrompts, hydratePrompts, promptPathOf } from './prompt-file.js';

export type SidecarLog = (message: string, data?: Record<string, unknown>) => void;

export class RunSidecars {
  private readonly evidencePath: string;
  private readonly promptPath: string;
  /** 已经在旁路文件里的 id（append 只写新的）。 */
  private appendedEvidence = new Set<string>();
  private appendedPrompts = new Set<string>();

  constructor(runPath: string, private readonly report: SidecarLog) {
    this.evidencePath = evidencePathOf(runPath);
    this.promptPath = promptPathOf(runPath);
  }

  /** 把这次新增的证据输出与提示词追加进旁路文件（只追加真正的增量）。 */
  async append(run: Run): Promise<void> {
    const freshEvidence = run.evidence.filter((item) => !this.appendedEvidence.has(item.id));
    if (freshEvidence.length) {
      await appendEvidence(this.evidencePath, freshEvidence);
      for (const item of freshEvidence) this.appendedEvidence.add(item.id);
    }
    const freshPrompts = run.tasks.filter((task) => task.prompt && !this.appendedPrompts.has(task.id));
    if (freshPrompts.length) {
      await appendPrompts(this.promptPath, freshPrompts);
      for (const task of freshPrompts) this.appendedPrompts.add(task.id);
    }
  }

  /** 读盘后把旁路填回 run（证据输出 + 提示词），并记住"哪些已经在盘上"。 */
  async hydrate(run: Run): Promise<void> {
    const evidence = await hydrateEvidence(run, this.evidencePath);
    if (evidence.readError) this.report('证据旁路文件读不出来：输出按空处理（run 主体仍然完整）', { path: this.evidencePath, error: evidence.readError });
    else if (evidence.badLines) this.report('证据旁路文件里有坏行，已跳过', { path: this.evidencePath, badLines: evidence.badLines });
    this.appendedEvidence = evidence.appended;

    const prompts = await hydratePrompts(run, this.promptPath);
    if (prompts.readError) this.report('提示词旁路文件读不出来：重派任务时拿不到提示词', { path: this.promptPath, error: prompts.readError });
    else if (prompts.badLines) this.report('提示词旁路文件里有坏行，已跳过', { path: this.promptPath, badLines: prompts.badLines });
    this.appendedPrompts = prompts.appended;
  }

  /** 清空 run：删掉两个旁路文件；删不掉只留痕（主文件写 null 之后不会再读它们）。 */
  async clear(): Promise<void> {
    this.appendedEvidence = new Set();
    this.appendedPrompts = new Set();
    try {
      await clearEvidence(this.evidencePath);
    } catch (error) {
      this.report('清空 run 时证据旁路文件删不掉（不影响清空本身）', { path: this.evidencePath, error: error instanceof Error ? error.message : String(error) });
    }
    try {
      await clearPrompts(this.promptPath);
    } catch (error) {
      this.report('清空 run 时提示词旁路文件删不掉（不影响清空本身）', { path: this.promptPath, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** 换了一份 run：旁路 id 追踪从零开始（新 run 的条目会在下一次 persist 时追加）。 */
  resetTracking(): void {
    this.appendedEvidence = new Set();
    this.appendedPrompts = new Set();
  }
}
