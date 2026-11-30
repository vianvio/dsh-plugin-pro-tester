/**
 * **派一批探针**：从"要派哪些方向/任务"到"任务已经在跑"这条编排，只在这里有一份。
 *
 * 为什么单独成文件：
 *
 * 1. **编排不该长在接口适配器里**。这段逻辑原本在 `panel-rpc/handlers.ts` 里：那个文件是"面板端点
 *    各自的实现"，却因为承担了"新建=开跑"的编排，一路把文件撑得很满（文件预算 500 行）。工具那条路（`tester_run`
 *    只返回下一步）与面板那条路（建完 run 立刻开跑）也因此各写各的。
 * 2. **"没派成"必须记进 run 的当前那份**。之前是 `pushEvent(捕获的 run)` + `store.persist()`：一旦
 *    这中间有人重读盘（`tester_status` 就会），改动落在孤儿对象上，磁盘上什么都没有——
 *    用户看到的是"点了没反应"（真事故见 `dispatch/worker.ts` 顶部）。这里统一走 `store.mutate`。
 */
import { pushEvent } from '../persistence/mutations.js';
import { dispatch } from './pool.js';
import type { RunStore } from '../persistence/run-store.js';
import type { Run } from '../domain/types.js';
import { sessionIdForRun } from '../domain/run-session.js';
import type { DispatchDeps, DispatchResult, DispatchTaskInput, SubagentSeam } from './seam.js';
import type { ContractKind } from '../method/contract-check.js';
import type { CleanupReport, CleanupRequest } from '../domain/temp-files.js';

export interface ProbeStartDeps {
  prepareMainSession?: (run: Run) => Promise<void>;
  /** 写 run 的唯一出口（host 装配时给的就是 `store.mutate` 的宿主 store）。 */
  store: RunStore;
  subagents: SubagentSeam | undefined;
  /** 子代理挂在谁下面（面板：那个会话的活 agent；工具：`exec.agent`）。 */
  parent: unknown;
  signal: AbortSignal;
  /** 「时效性核对」那段正文的解析口（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.webRecipe`）。 */
  webRecipe: () => string;
  /** 「交回之前先自校」那段正文（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.contractRecipe`）。 */
  contractRecipe?: (input: { resultPath: string; kind: ContractKind }) => string;
  /** 读交付文件（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.readResultFile`）。 */
  readResultFile?: DispatchDeps['readResultFile'];
  /** 收尾清理（宿主注入；见 `seam.ts` 的 `DispatchDeps.cleanup`）。 */
  cleanup?: (request: CleanupRequest) => Promise<CleanupReport>;
  /** 探针回收后自动执行其自带可执行用例（见 `seam.ts` 的 `DispatchDeps.autoRunCases`）。 */
  autoRunCases?: DispatchDeps['autoRunCases'];
  /** 子代理登记（宿主注入；见 `seam.ts` 的 `DispatchDeps.trackChild`）。 */
  trackChild?: (sessionId: string | undefined, child: { dispose(): Promise<void> }) => () => void;
  /** 复用同一个子代理会话（宿主注入；见 `seam.ts` 的 `DispatchDeps.reuse`）。 */
  reuse?: import('./seam.js').DispatchDeps['reuse'];
  /** 这次分派属于哪个会话（停止开关按会话记）。 */
  sessionId?: string;
  log?: (message: string, data?: Record<string, unknown>) => void;
  /** 失败路径的留痕口（见 `dispatch/seam.ts` 的 `DispatchDeps.logWarn`）。 */
  logWarn?: (message: string, data?: Record<string, unknown>) => void;
}

/** 一次"开跑"的结果：面板用它决定显示什么，工具用它决定回什么 JSON。 */
export interface ProbeStartOutcome extends Pick<DispatchResult, 'started' | 'provider' | 'concurrency' | 'background'> {
  /** 派不出去的原因（没有子代理服务 / 拿不到父代理 / run 被换掉）。 */
  unavailable?: string;
  unknownStrategies?: string[];
  unknownChecks?: string[];
  /** `wait: true` 时每个任务的结局。 */
  settled?: DispatchResult['settled'];
}

/** 面板「开始执行」的回执形状（也用于工具那条路的自检）。 */
export interface AutoDispatch {
  started: boolean;
  provider?: string;
  concurrency?: number;
  tasks?: number;
  reason?: string;
}

/**
 * 派一批探针。**不抛**：为什么没派成（`unavailable` / 抛出来的异常）由调用方决定怎么显示——
 * 面板的重跑按钮该如实报错，新建那条路则要留下一份 run。
 */
export async function startProbes(
  deps: ProbeStartDeps,
  run: Run,
  input: { strategies?: string[]; tasks?: DispatchTaskInput[]; checks?: string[]; provider?: string; concurrency?: number; wait?: boolean },
): Promise<ProbeStartOutcome> {
  let sessionId: string | undefined;
  try { sessionId = sessionIdForRun(run, deps.sessionId); } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    (deps.logWarn ?? deps.log)?.('派发前置校验失败（主会话归属冲突）', { runId: run.id, sessionId: deps.sessionId, error: reason });
    return { started: [], provider: '', concurrency: 0, unavailable: reason };
  }
  const parentSessionId = (deps.parent as { session?: { id?: string } } | undefined)?.session?.id;
  if (sessionId && parentSessionId && sessionId !== parentSessionId) {
    const reason = '子代理的父会话与诊断绑定的主会话不一致，已拒绝派发。';
    (deps.logWarn ?? deps.log)?.('派发前置校验失败（父会话与绑定会话不一致）', { runId: run.id, sessionId, parentSessionId });
    return { started: [], provider: '', concurrency: 0, unavailable: reason };
  }
  const boundRun = sessionId ? { ...run, sessionId } : run;
  try {
    // 老记录首次明确归属后也落盘，后续补跑和复核不可再次改变主会话。
    if (sessionId && !run.sessionId) await deps.store.mutate((live) => {
      if (live.id !== run.id) throw new Error('诊断记录已改变，未绑定主会话。');
      sessionIdForRun(live, sessionId);
      live.sessionId = sessionId;
    });
    await deps.prepareMainSession?.(boundRun);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    (deps.logWarn ?? deps.log)?.('派发前绑定/唤醒主会话失败', { runId: run.id, sessionId, error: reason });
    return { started: [], provider: '', concurrency: 0, unavailable: reason };
  }
  return dispatch(
    { run: boundRun, subagents: deps.subagents, parent: deps.parent, signal: deps.signal, webRecipe: deps.webRecipe, contractRecipe: deps.contractRecipe, readResultFile: deps.readResultFile, cleanup: deps.cleanup, ...(deps.autoRunCases ? { autoRunCases: deps.autoRunCases } : {}), ...(deps.reuse ? { reuse: deps.reuse } : {}),
    // 会话在这里绑定一次：worker 只认"登记这个句柄"，不知道也不该知道这是哪个会话。
    ...(deps.trackChild ? { trackChild: (child: { dispose(): Promise<void> }) => deps.trackChild!(sessionId, child) } : {}),
    mutate: (change) => deps.store.mutate(change), log: deps.log, logWarn: deps.logWarn },
    input,
  );
}

/**
 * 把"这次没能开跑"**如实记进 run**（面板只读 run，所以这是它唯一能看见的地方）。
 *
 * 走 `store.mutate` 并按 id 认人：run 已经被换掉/清空就不写，另记一条日志——绝不写进一份作废的副本。
 */
export async function recordDispatchFailure(deps: ProbeStartDeps, runId: string, reason: string): Promise<void> {
  try {
    await deps.store.mutate((current) => {
      if (current.id !== runId) return;
      pushEvent(current, 'note', `自动开跑失败：${reason}`);
    });
    // 派不出去是**失败**，不是过程留痕：走 warn 口（宿主接的是 `diag.warn`）。
    (deps.logWarn ?? deps.log)?.('自动开跑失败', { runId, reason });
  } catch (error) {
    (deps.logWarn ?? deps.log)?.('自动开跑失败，而且这条原因没能记进 run（run 已经不在了？）', { runId, reason, error: error instanceof Error ? error.message : String(error) });
  }
}
