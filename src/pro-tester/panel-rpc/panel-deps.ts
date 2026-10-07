/**
 * 面板端点共用的两件小事：**这个会话的分派依赖** 与 **「按提交记录」的选择展开**。
 *
 * 抽出来是因为 `handlers.ts` 贴着 260 行预算：它是端点表，不该再长这两段；而这两段本身
 * 与端点无关（一个拼 `ProbeStartDeps`，一个把勾选展开成具体提交与文件）。
 */
import { expandSelectionInput } from '../git/targets.js';
import type { ScopeTarget } from '../domain/types.js';
import type { ProbeStartDeps } from '../dispatch/start.js';
import type { SubagentSeam } from '../dispatch/seam.js';

export type PanelBody = Record<string, unknown>;

/** 端点能拿到的那点宿主面（`HandlerDeps` 里这两段用到的那几项）。 */
export interface PanelSeams {
  storeFor: (sessionId?: string) => ProbeStartDeps['store'];
  subagents: SubagentSeam | undefined;
  resolveParent?: (sessionId?: string) => unknown | undefined;
  log: (message: string, data?: Record<string, unknown>) => void;
}

/** 面板这条路上，工作区/会话 id 都从 body 来（面板现读当前会话）。 */
export const textOf = (body: PanelBody, key: string): string | undefined =>
  typeof body[key] === 'string' && (body[key] as string).trim() ? (body[key] as string).trim() : undefined;

/**
 * 面板递给分派器的依赖：store + 子代理 + **这个会话的活父代理**。
 *
 * 父代理**可能是 `undefined`**，而这不是错——"拿不到"由 `dispatch()` 统一拒绝（判据只有一份：
 * 这台宿主能不能并行、有没有父代理，工具那条路读的是同一个）。特意**不在这里抢先报错**：
 * 面板抢先报，就会出现"面板说 A、工具说 B"。
 */
export const probeDeps = (deps: PanelSeams, body: PanelBody): ProbeStartDeps => ({
  store: deps.storeFor(textOf(body, 'sessionId')),
  subagents: deps.subagents,
  parent: deps.resolveParent?.(textOf(body, 'sessionId')),
  signal: new AbortController().signal,
  log: deps.log,
});

/**
 * 主对话（那个会话的活 agent）的原始状态：面板上动作按钮的 loading 读它（判据在 domain 的
 * `agentWorking`，这里只负责把值原样带过去）。
 *
 * **不猜**：`resolveParent` 找不到会话就返回 `undefined`，这里如实给 `null`——"读不到"不等于
 * "它在忙"，面板会当作不在忙（按钮照常可点），而不是永远转着。
 */
export const mainStatus = (deps: PanelSeams, body: PanelBody): { status: string | null } => {
  const parent = deps.resolveParent?.(textOf(body, 'sessionId')) as { status?: unknown } | undefined;
  return { status: typeof parent?.status === 'string' ? parent.status : null };
};

/**
 * 面板的"按提交记录"入口：把选中的东西展开成具体提交与文件。
 *
 * **判据不在这里**：`git/targets.ts` 的 `expandSelectionInput` 是「哪些勾选合法 / 怎么展开」唯一的
 * 一份实现，工具那条路（`tools/run.ts`）调的是同一个函数——两边对同一份 payload 必须给出同一种范围
 * （真发现 f_bebc7cc4：两处谓词各写一遍，空 repo 一边丢、一边接受）。
 */
export async function expandSelections(body: PanelBody, cwd: string): Promise<ScopeTarget[]> {
  return expandSelectionInput(body.targets, cwd);
}
