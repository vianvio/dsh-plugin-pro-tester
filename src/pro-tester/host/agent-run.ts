/**
 * **按会话找到那份 run**（以及我们用到的那一小块 agent 面）。
 *
 * "这个会话现在在干什么"= 它的 agent（活的那个）+ 它的 run（状态）；修复监督每次事件都要这两样，
 * 所以放在一处：`agentRunOf(deps, sessionId)` 读盘失败一律当"没有"——**绝不因为读盘失败就去拦人**。
 *
 * 从 `notify.ts` 拆出来：那边是"往主对话投递"，这边是"按会话取状态"，各自一个主题，
 * 也就各自守得住装配层的行数预算。
 */
import type { Run } from '../domain/types.js';
import type { RunStore } from '../persistence/run-store.js';

/** 我们用到的那一小块 agent 面（宿主换版本只改这一处）。 */
export interface AgentLike {
  id?: string;
  steer?(message: unknown): void;
  followup?(message: unknown): void;
}

/** 需要"按会话找那份 run"的宿主模块（修复监督）的依赖形状。 */
export interface FixLoopDeps {
  storeFor: (sessionId?: string) => RunStore;
  agents: () => { get(id: string): unknown } | undefined;
  log: (message: string, data?: Record<string, unknown>) => void;
  logWarn: (message: string, data?: Record<string, unknown>) => void;
  enabled: () => boolean;
}

/**
 * 读**那一个会话**的 run（读不出来当"没有"：绝不因为读盘失败就去拦人）。
 *
 * 放在这里而不是修复监督那个文件里：它与 `liveAgentFor` 是同一件事的两半——"按会话找到那份状态"。
 */
export async function agentRunOf(deps: FixLoopDeps, sessionId: string | undefined): Promise<{ store: RunStore; run: Run } | undefined> {
  if (!sessionId) return undefined;
  try {
    const store = deps.storeFor(sessionId);
    await store.load();
    const run = store.current();
    return run ? { store, run } : undefined;
  } catch (error) {
    deps.logWarn('按会话读 run 失败（这次不动手）', { sessionId, error: String(error) });
    return undefined;
  }
}

export interface AgentLike {
  id?: string;
  steer?(message: unknown): void;
  followup?(message: unknown): void;
}

export interface FixLoopDeps {
  /** 按会话取那份 run（与面板、工具同一条路）；`agents` 现取（可能没有）。 */
  storeFor: (sessionId?: string) => RunStore;
  agents: () => { get(id: string): unknown } | undefined;
  log: (message: string, data?: Record<string, unknown>) => void;
  logWarn: (message: string, data?: Record<string, unknown>) => void;
  /** 这个开关整体关掉时，什么都不做（默认开；见 `persistence/config.ts` 的 `fixLoop`）。 */
  enabled: () => boolean;
}

