/**
 * 八个工具共用的东西：依赖、输出契约、前置检查（张数与 `TOOL_NAMES` 一致，改张数时这里也要改）。
 *
 * 每个工具的 `description` 都是**契约的一部分**：模型只看得到它，所以"没跑过的不算发现"
 * 这句纪律必须在 description 里出现一次，而不是只写在 skill 里（skill 可能没被加载）。
 */
import type { Run } from '../domain/types.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import type { RunStore } from '../persistence/run-store.js';

/** 工具的执行上下文里我们用到的那一点：`agent`（会话归属）与 `signal`（取消）。 */
export interface ToolExec {
  agent?: { session?: { id?: unknown } };
  /** 取消信号（分派把它传给子代理）。 */
  signal?: AbortSignal;
}

export interface ToolDeps {
  /**
   * **这个会话**的那份 run（按会话隔离：不同会话互不干扰）。
   * 会话 id 从 `exec.agent.session.id` 来——工具总是某个 agent 调起来的；拿不到时落进"无会话"桶。
   */
  storeFor: (sessionId?: string) => RunStore;
  /** 现取：这台宿主可能没有子代理服务，也可能晚于本插件上线。 */
  subagents: () => SubagentSeam | undefined;
  log: (message: string, data?: Record<string, unknown>) => void;
}

/** 所有 tester_* 工具的输出都是纯文本内容块——只留这一份，免得七个文件各写一遍。 */
export const text = {
  schema: { type: 'string' as const },
  render: (_args: unknown, body: string) => [{ type: 'text' as const, text: body }],
};

/** 这次调用属于哪个会话：`exec.agent` 的会话 id。工具总是由某个 agent 调的，缺了就是无会话调用。 */
export function sessionOf(exec: ToolExec | undefined): string | undefined {
  const id = exec?.agent?.session?.id;
  return id === undefined ? undefined : String(id);
}

/** 所有写操作共用的前置：拿到 run，没有就让调用方先开一个（错误信息里给出下一步）。 */
export async function requireRun(store: RunStore): Promise<Run> {
  await store.load();
  const run = store.current();
  if (!run) throw new Error('还没有 run：先用 tester_run 开一个（或让用户在右侧面板里新建）。');
  return run;
}
