/**
 * 「这个会话的活代理是哪一个」——**只有这一处答案**。
 *
 * 两件事读它，而且都必须拿到**真的** Agent 对象（不是 id、不是壳）：
 *
 * 1. 面板的「派探针」：子代理要挂到父代理的 ctx 上（`parent.ctx.agents.create(...)`），
 *    驱动还会读 `parent.options` / `parent.session` 来定子代理的模型与委派深度。
 *    **传 `undefined` 会直接炸**——`Cannot read properties of undefined (reading 'options')`，
 *    而且是在子代理驱动里炸的，面板上只能看到这句天书。
 * 2. 面板的「开始修复」：把待检查清单作为一条用户消息投进主对话（`agent.inject`）。
 *
 * 读服务一律走 `ctx.get`（注入无关的安全读法，理由见 `services.ts`）。
 */
import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { readService } from './services.js';

/** 本插件用到的那一小块 agent 形状：投消息 + 当子代理的父代理 + 这个会话的工作区。 */
export interface AgentSeam {
  inject(message: unknown): void;
  /**
   * 这个 agent 的会话。**工作区在 `session.header.cwd`**——那是官方契约，不是我们发明的：
   * `@deepseek-ai/dsh-tool-bash` 的 `resolveWorkdir` 与 `dsh-tool-fs` 的 `sessionCwd()` 读的都是它，
   * 工具那条路（`tools/shared.ts` 的 `cwdOf`）读的也是它。面板那条路按会话 id 反查，靠的就是这里。
   */
  session?: { header?: { cwd?: unknown } };
}

/**
 * 某个 agent 的工作区：`session.header.cwd`（非空字符串才算数，别的类型一律"读不到"）。
 *
 * 拿不到就返回 `undefined`——面板那条路（`cwdForPanel`）会退到进程目录，但**来源会一起报出去**，
 * 让"取不到"变成一句看得见的话，而不是一个看起来正常的错误目录。
 */
export function sessionCwdOf(agent: AgentSeam | undefined): string | undefined {
  const cwd = agent?.session?.header?.cwd;
  return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : undefined;
}

export interface AgentsSeam {
  get(id: unknown): AgentSeam | undefined;
  roots?(): AgentSeam[];
}

/** agents 服务（没有就是 undefined：这台宿主接不上会话）。 */
export function agentsOf(ctx: Context): AgentsSeam | undefined {
  const agents = readService<AgentsSeam>(ctx, 'agents');
  return agents?.get ? agents : undefined;
}

/**
 * 会话 id → 活的 agent。
 *
 * `guessSoleRoot` 决定"会话不在内存里"时要不要退而求其次：
 *
 * * **选父代理（派探针）时不猜**——子代理会继承父代理的工作区与作用域，猜错就是把探针派到别人的
 *   会话上，代价是一份跑错地方、还看起来很像真的的报告。拿不到就如实拒绝，让用户先打开那个会话。
 * * **投消息（开始修复）时可以猜一个**——那时全局只有一个根 agent，它就是要修的那个；猜错的代价
 *   只是把工单投给了一个人（而不是投到错误的工作区去跑）。
 */
export function liveAgentFor(ctx: Context, sessionId?: string, options: { guessSoleRoot?: boolean } = {}): AgentSeam | undefined {
  const agents = agentsOf(ctx);
  if (!agents) return undefined;
  const exact = sessionId ? agents.get(SessionId(sessionId)) : undefined;
  if (exact || !options.guessSoleRoot) return exact;
  const roots = agents.roots?.();
  return roots?.length === 1 ? roots[0] : undefined;
}

/**
 * 面板要的那两个"按会话 id 拿活 Agent"的口子，**成对给出**：
 *
 * * `resolveParent` —— 派探针的父代理（**不猜**根 agent：猜错就是把探针派到别人的会话上去跑）；
 * * `sessionCwd` —— 那个会话的工作区（`session.header.cwd`，与 bash/fs 工具读的是同一个字段）。
 *
 * 成对给的理由：两个口子必须由**同一个** `liveAgentFor` 决定"谁是这个会话的 agent"，分成两处接线
 * 迟早会出现"派探针看的是 A、工作区算的是 B"。而 `sessionCwd` 是面板那条路的第二道保险：
 * 客户端读不到会话时（DSH 0.2.0 删掉了会话列表快照上的 `current`），面板端点靠它才不会掉进
 * `process.cwd()`（宿主进程目录，一个 git 仓库都没有）。
 */
export function panelAgentSeams(ctx: Context): { resolveParent: (sessionId?: string) => AgentSeam | undefined; sessionCwd: (sessionId?: string) => string | undefined } {
  const agentOf = (sessionId?: string): AgentSeam | undefined => liveAgentFor(ctx, sessionId);
  return { resolveParent: agentOf, sessionCwd: (sessionId) => sessionCwdOf(agentOf(sessionId)) };
}
