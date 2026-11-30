/** 续话子代理名册与结果等待（判据在 `domain/reuse.ts`，平台调用在 `host/resident.ts`，读盘走 `host/result-file.ts`）。 */
import { configFlag } from '../persistence/config.js';
import type { Run } from '../domain/types.js';
import { diag } from './diagnostics.js';
import { drainResident } from './resident.js';
import { readResultFileFor } from './result-file.js';

interface Kept { childId: string; at: number; parent: unknown; }

const rosters = new Map<string, Map<string, Kept>>();
export const REUSE_TTL_MS = 20 * 60 * 1000;
export const REUSE_MAX = 6;

export function reuseEnabled(): boolean {
  return configFlag('DSH_PRO_TESTER_REUSE_CHILDREN', 'reuseChildren');
}

const rosterOf = (sessionId: string | undefined): Map<string, Kept> => {
  const key = sessionId ?? '__no-session__';
  const known = rosters.get(key);
  if (known) return known;
  const fresh = new Map<string, Kept>();
  rosters.set(key, fresh);
  return fresh;
};

const drainLogged = (service: unknown, parent: unknown, childIds: string[], why: string, sessionId?: string): Promise<void> =>
  drainResident(service, parent, childIds).catch((error) => {
    diag.warn('reuse', `释放常驻子代理失败（${why}）`, {
      sessionId, childIds, error: error instanceof Error ? error.message : String(error),
    });
  });

/** 取一个还能用的孩子（过期的不算，随手清掉并 drain 释放常驻席位）。 */
export function takeKept(sessionId: string | undefined, key: string, service?: unknown): Kept | undefined {
  const roster = rosterOf(sessionId);
  const kept = roster.get(key);
  if (!kept) return undefined;
  if (Date.now() - kept.at > REUSE_TTL_MS) {
    roster.delete(key);
    if (service) void drainLogged(service, kept.parent, [kept.childId], 'TTL 过期', sessionId);
    return undefined;
  }
  return kept;
}

/** 留下一个孩子（超上限时把最旧的挪出名单，并立刻 drain 释放常驻席位）。 */
export function keepChild(sessionId: string | undefined, key: string, childId: string, parent: unknown, service?: unknown): void {
  const roster = rosterOf(sessionId);
  const replaced = roster.get(key);
  if (replaced && replaced.childId !== childId && service) {
    void drainLogged(service, replaced.parent, [replaced.childId], '同键替换', sessionId);
  }
  roster.set(key, { childId, at: Date.now(), parent });
  while (roster.size > REUSE_MAX) {
    const oldest = [...roster.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!oldest) break;
    roster.delete(oldest[0]);
    if (service) void drainLogged(service, oldest[1].parent, [oldest[1].childId], '超出名册上限', sessionId);
  }
}

/** 复用失败（投追问失败/超时/非契约）时显式摘除名册项并 drain 释放常驻席位。 */
export async function evictKept(sessionId: string | undefined, key: string, service?: unknown): Promise<void> {
  const roster = rosterOf(sessionId);
  const kept = roster.get(key);
  if (!kept) return;
  roster.delete(key);
  if (service) await drainLogged(service, kept.parent, [kept.childId], '复用失败淘汰', sessionId);
}

export function keptChildren(sessionId: string | undefined): Kept[] {
  return [...rosterOf(sessionId).values()];
}

export function rosterSessionIds(): string[] {
  return [...rosters.keys()];
}

export function clearRoster(sessionId: string | undefined): Kept[] {
  const roster = rosterOf(sessionId);
  const all = [...roster.values()];
  roster.clear();
  return all;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 复用 `host/result-file.ts` 锚定 `run.scope.repo` 等待结果文件；`signal` 中止时立即清定时器退出。 */
export async function awaitDraft(
  path: string,
  since: number,
  timeoutMs: number,
  signal?: AbortSignal,
  run?: Pick<Run, 'scope'>,
): Promise<string | undefined> {
  const anchor: Pick<Run, 'scope'> = run ?? { scope: { paths: [] } };
  const deadline = Date.now() + timeoutMs;
  let lastWarned: string | undefined;
  while (Date.now() < deadline) {
    if (signal?.aborted) return undefined;
    const outcome = await readResultFileFor(anchor, { path, since });
    if (outcome.ok) return outcome.text;
    if (outcome.reason === 'unreadable' && outcome.detail !== lastWarned) {
      lastWarned = outcome.detail;
      diag.warn('reuse', '等待常驻结果文件时读取异常', { path, detail: outcome.detail });
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleepAbortable(Math.min(500, remaining), signal);
  }
  return undefined;
}
