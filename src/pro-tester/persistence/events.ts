/**
 * run 的时间线：一条事件 + 环形缓冲上限。
 *
 * 从 `mutations.ts` 拆出来（单文件预算 260 行）：证据驱逐的通知也要用 `pushEvent`，
 * 而驱逐策略住在 `evict.ts`——这样谁都 import 谁都不成环（`mutations.ts` 仍然 re-export 它，
 * 调用方不用改 import 路径）。
 */
import { syncPhase } from '../domain/run.js';
import { MAX_EVENTS, type Phase, type Run } from '../domain/types.js';

export function pushEvent(run: Run, phase: Phase | 'note', message: string, data?: Record<string, unknown>): Run {
  run.events.push({ at: Date.now(), phase, message, ...(data ? { data } : {}) });
  if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
  run.updatedAt = Date.now();
  return syncPhase(run);
}
