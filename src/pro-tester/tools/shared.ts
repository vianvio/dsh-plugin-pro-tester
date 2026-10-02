/**
 * 七个工具共用的东西：依赖、输出契约、前置检查。
 *
 * 每个工具的 `description` 都是**契约的一部分**：模型只看得到它，所以"没跑过的不算发现"
 * 这句纪律必须在 description 里出现一次，而不是只写在 skill 里（skill 可能没被加载）。
 */
import type { Run } from '../domain/types.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import type { RunStore } from '../persistence/run-store.js';

export interface ToolDeps {
  store: RunStore;
  /** 现取：这台宿主可能没有子代理服务，也可能晚于本插件上线。 */
  subagents: () => SubagentSeam | undefined;
  log: (message: string, data?: Record<string, unknown>) => void;
}

/** 所有 tester_* 工具的输出都是纯文本内容块——只留这一份，免得七个文件各写一遍。 */
export const text = {
  schema: { type: 'string' as const },
  render: (_args: unknown, body: string) => [{ type: 'text' as const, text: body }],
};

/** 所有写操作共用的前置：拿到 run，没有就让调用方先开一个（错误信息里给出下一步）。 */
export async function requireRun(store: RunStore): Promise<Run> {
  await store.load();
  const run = store.current();
  if (!run) throw new Error('还没有 run：先用 tester_run 开一个（或让用户在右侧面板里新建）。');
  return run;
}
