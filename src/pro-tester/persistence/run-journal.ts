/**
 * run 的**增量日志 + 按需快照**（真发现 f_e2971854 的根治件）。
 *
 * 盘上三份东西：
 *
 * * `<path>` —— 快照：一次完整 run（瘦身版：证据输出/提示词在旁路文件里），带 `__rev` / `__runId`；
 * * `<path>.delta.jsonl` —— 增量：一行一条 `{runId, rev, ...}`，只记"这次改了什么"；
 * * 旁路文件（证据输出、提示词）—— append-only，见 `evidence-file.ts` / `prompt-file.ts`。
 *
 * 读：快照 + 重放 `rev > __rev` 且 `runId` 匹配的增量。写：每次 mutate 只 append 一条增量；
 * 增量攒到阈值（64KB 或快照的一半）才写一次新快照并清空增量。于是 `await mutate` 的落盘代价与
 * **这次改了什么**成正比，而不是整份 run × mutate 次数。
 *
 * 崩溃安全：快照用 `writeFileAtomic`（换文件是原子的），快照内嵌 `__rev`；增量按 rev 过滤，
 * 重复/过期重放都被 `rev > __rev` 挡掉。旧的增量只影响旧 run 的 id——`runId` 不匹配直接忽略。
 */
import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import type { Run } from '../domain/types.js';
import { applyDelta, cacheRun, diffRun, emptyCaches, slimRun, type RunCaches, type RunDelta } from './run-delta.js';

/** 增量攒到这个量就压一次快照；与快照大小的一半取大者。 */
const MAX_DELTA_CHARS = 64 * 1024;

export const deltaPathOf = (snapshotPath: string): string => `${snapshotPath}.delta.jsonl`;

export interface JournalLoad {
  /** 快照 + 增量合并之后的原始对象（还没过 `normalizeRun`——形状不对要交给它抛）。 */
  raw: unknown;
  rev: number;
  badLines: number;
  snapshotBytes: number;
  deltaBytes: number;
  /** 老格式（快照里还嵌着证据输出/提示词，没有 `__rev`）：下一次落盘要压成瘦身快照。 */
  legacy: boolean;
  /** 增量文件读不动时的原因（快照仍然可用，调用方留一行日志即可）。 */
  readError?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export class RunJournal {
  private rev = 0;
  private caches: RunCaches | null = null;
  private hasSnapshot = false;
  private snapshotBytes = 0;
  private deltaBytes = 0;
  /** 下一次落盘强制压快照（老格式迁移用：把嵌在主体里的输出/提示词拆进旁路）。 */
  private forceCompact = false;

  constructor(readonly snapshotPath: string, private readonly sidecars?: (run: Run) => Promise<void>) {}

  /** 读快照 + 重放增量。文件不存在（ENOENT）或写着 `null`（被 clear 过）→ undefined，安静。 */
  async load(): Promise<JournalLoad | undefined> {
    const text = await readFile(this.snapshotPath, 'utf8');
    if (!text.trim() || text.trim() === 'null') return undefined;
    const parsed = JSON.parse(text) as unknown;

    let merged: unknown = parsed;
    let rev = 0;
    let badLines = 0;
    let deltaBytes = 0;
    let readError: string | undefined;
    let legacy = true; // 没有 __rev 的就是老格式：下一次落盘压成瘦身快照（证据/提示词已经在旁路里）
    if (isRecord(parsed)) {
      if (typeof parsed.__rev === 'number' && Number.isFinite(parsed.__rev)) {
        rev = parsed.__rev;
        legacy = false;
      }
      const runId = typeof parsed.__runId === 'string' ? parsed.__runId : typeof parsed.id === 'string' ? parsed.id : '';
      // 合并前先把 keyed 数组补齐：老文件可能缺某个数组，applyDelta 按 keyed 补丁操作它们。
      const base = {
        ...parsed,
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        findings: Array.isArray(parsed.findings) ? parsed.findings : [],
        evidence: Array.isArray(parsed.evidence) ? parsed.evidence : [],
        events: Array.isArray(parsed.events) ? parsed.events : [],
      } as unknown as Run;
      try {
        const deltaText = await readFile(deltaPathOf(this.snapshotPath), 'utf8');
        deltaBytes = Buffer.byteLength(deltaText);
        for (const line of deltaText.split('\n')) {
          if (!line.trim()) continue;
          try {
            const delta = JSON.parse(line) as RunDelta;
            if (!isRecord(delta) || typeof delta.rev !== 'number' || typeof delta.runId !== 'string') {
              badLines += 1;
              continue;
            }
            if (delta.runId !== runId || delta.rev <= rev) continue; // 别的 run 的残留 / 快照里已经有了
            applyDelta(base, delta);
            rev = delta.rev;
          } catch {
            badLines += 1;
          }
        }
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== 'ENOENT') readError = error instanceof Error ? error.message : String(error);
      }
      merged = base;
      delete (merged as Record<string, unknown>).__rev;
      delete (merged as Record<string, unknown>).__runId;
    }
    return { raw: merged, rev, badLines, snapshotBytes: Buffer.byteLength(text), deltaBytes, legacy, ...(readError ? { readError } : {}) };
  }

  /** 读盘之后把日志对齐到当前状态：下一次 diff 才知道哪些没变。 */
  seed(run: Run, load: JournalLoad): void {
    this.caches = cacheRun(run);
    this.rev = load.rev;
    this.hasSnapshot = true;
    this.snapshotBytes = load.snapshotBytes;
    this.deltaBytes = load.deltaBytes;
    // 老格式（没有 __rev）：下一次 persist 直接压一份瘦身快照——一次性迁移，不用等增量攒满。
    this.forceCompact = load.legacy;
  }

  /** 日志不可信了（坏文件被改名留档 / 换了 run）：下一次 persist 从零写一份新快照。 */
  reset(): void {
    this.caches = null;
    this.rev = 0;
    this.hasSnapshot = false;
    this.snapshotBytes = 0;
    this.deltaBytes = 0;
    this.forceCompact = false;
  }

  /**
   * 坏快照改名留档：下一次写盘就不会把它直接覆盖掉（面板之外的人还能把它捞回来）。
   * 顺带复位增量日志并清掉旧增量——主体都不可信了，旧增量更不该被重放到下一份同名 run 上。
   */
  async quarantine(reason: string, error: unknown, report: (message: string, data?: Record<string, unknown>) => void): Promise<void> {
    const detail = error instanceof Error ? `${error.name}: ${error.message.split('\n')[0]}` : String(error);
    const saved = `${this.snapshotPath}.broken-${Date.now()}`;
    let kept = '';
    try {
      await rename(this.snapshotPath, saved);
      kept = saved;
    } catch (renameError) {
      kept = `（改名留档失败：${renameError instanceof Error ? renameError.message.split('\n')[0] : String(renameError)}）`;
    }
    this.reset();
    try {
      await this.clearDeltas();
    } catch (clearError) {
      report('坏文件留档后增量文件清不掉（下次写快照会盖住它）', {
        path: this.snapshotPath,
        error: clearError instanceof Error ? clearError.message : String(clearError),
      });
    }
    report('run 文件读不出来，已当作空处理（内容不是一份可用的 run 或被改名为 .broken-* 留档）', {
      path: this.snapshotPath,
      reason,
      error: detail,
      savedAs: kept,
    });
  }

  /** 清掉增量文件（reset 之后旧增量不该再被重放）。 */
  async clearDeltas(): Promise<void> {
    await writeFile(deltaPathOf(this.snapshotPath), '');
  }

  /** 清空 run（`store.clear()`）：写 `null` 快照 + 清增量 + 复位。返回 true：这是一次真实落盘。 */
  async clear(): Promise<boolean> {
    await writeFileAtomic(this.snapshotPath, 'null\n', { mode: 0o600, dirMode: 0o700 });
    await this.clearDeltas();
    this.reset();
    return true;
  }

  /**
   * 落一笔改动：先追加新旁路（证据/提示词），再算增量。
   * 返回"这次真的写盘了吗"——没变返回 false（一个字都不写）。
   */
  async persist(run: Run): Promise<boolean> {
    await this.sidecars?.(run);
    const rev = this.rev + 1;
    const { delta, next } = diffRun(this.caches ?? emptyCaches(), run, rev);
    if (!delta) return false;

    const line = `${JSON.stringify(delta)}\n`;
    const compact = this.forceCompact || !this.hasSnapshot || this.deltaBytes + Buffer.byteLength(line) > Math.max(MAX_DELTA_CHARS, this.snapshotBytes / 2);
    if (compact) {
      // 快照内嵌 __rev：崩溃在"快照已写、增量未清"之间时，旧增量被 `rev > __rev` 挡掉。
      const text = JSON.stringify({ ...slimRun(run), __rev: rev, __runId: run.id });
      await writeFileAtomic(this.snapshotPath, text, { mode: 0o600, dirMode: 0o700 });
      await this.clearDeltas();
      this.snapshotBytes = Buffer.byteLength(text);
      this.deltaBytes = 0;
      this.hasSnapshot = true;
      this.forceCompact = false;
    } else {
      await appendFile(deltaPathOf(this.snapshotPath), line, { mode: 0o600 });
      this.deltaBytes += Buffer.byteLength(line);
    }
    this.rev = rev;
    this.caches = next;
    return true;
  }
}
