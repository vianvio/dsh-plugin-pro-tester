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
   * 这个 agent 的会话。**工作区在 `session.header.cwd`**（DSH 0.3.0 另有 `workingDirectory.get(session)`
   * 跟踪 worktree 等目录迁移）——工具那条路（`tools/shared.ts` 的 `cwdOf`）与面板反查共用这组契约。
   */
  session?: {
    header?: {
      cwd?: unknown;
      origin?: unknown;
      parentSession?: unknown;
      delegationDepth?: unknown;
    };
  };
}

export interface WorkingDirectorySeam {
  get?(session: unknown): string;
}

/**
 * 某个 agent 的工作区：有 `session.header.cwd` 时优先读 0.3.0 `workingDirectory.get(session)`
 * （覆盖 worktree 迁移后的真实目录），否则回退 `session.header.cwd`。
 *
 * 拿不到就返回 `undefined`——面板那条路（`cwdForPanel`）会退到进程目录，但**来源会一起报出去**，
 * 让"取不到"变成一句看得见的话，而不是一个看起来正常的错误目录。
 */
export function sessionCwdOf(agent: AgentSeam | undefined, workingDirectory?: WorkingDirectorySeam): string | undefined {
  const session = agent?.session;
  const headerCwd = typeof session?.header?.cwd === 'string' && session.header.cwd.trim()
    ? session.header.cwd.trim()
    : undefined;
  if (headerCwd && session && typeof workingDirectory?.get === 'function') {
    try {
      const active = workingDirectory.get(session);
      if (typeof active === 'string' && active.trim()) return active.trim();
    } catch { /* 读不到 workingDirectory 时回退 session.header.cwd */ }
  }
  return headerCwd;
}

export interface AgentsSeam {
  get(id: unknown): AgentSeam | undefined;
  /** DSH 0.2.x 提供 `roots()`；DSH 0.3.0 移除 `roots()`，改为经 `list()` 按 session header 筛顶层会话。 */
  roots?(): AgentSeam[];
  list?(): AgentSeam[];
}

function isSubagent(agent: AgentSeam): boolean {
  const header = agent.session?.header;
  return header?.origin === 'subagent'
    || (typeof header?.delegationDepth === 'number' && header.delegationDepth > 0);
}

function rootAgentsOf(agents: AgentsSeam): AgentSeam[] | undefined {
  if (typeof agents.roots === 'function') return agents.roots();
  if (typeof agents.list === 'function') return agents.list().filter((agent) => !isSubagent(agent));
  return undefined;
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
 * * **未提供 id 的旧调用**可退到唯一根 agent；明确给了 id 就必须命中，不能把诊断消息投给别人。
 */
export function liveAgentFor(ctx: Context, sessionId?: string, options: { guessSoleRoot?: boolean } = {}): AgentSeam | undefined {
  const agents = agentsOf(ctx);
  if (!agents) return undefined;
  const exact = sessionId ? agents.get(SessionId(sessionId)) : undefined;
  if (exact || sessionId || !options.guessSoleRoot) return exact;
  const roots = rootAgentsOf(agents);
  return roots?.length === 1 ? roots[0] : undefined;
}

/**
 * 面板要的那两个"按会话 id 拿活 Agent"的口子，**成对给出**：
 *
 * * `resolveParent` —— 派探针的父代理（**不猜**根 agent：猜错就是把探针派到别人的会话上去跑）；
 * * `sessionCwd` —— 那个会话的工作区（`workingDirectory.get` / `session.header.cwd`）。
 *
 * 成对给的理由：两个口子必须由**同一个** `liveAgentFor` 决定"谁是这个会话的 agent"，分成两处接线
 * 迟早会出现"派探针看的是 A、工作区算的是 B"。而 `sessionCwd` 是面板那条路的第二道保险：
 * 客户端读不到会话时（DSH 0.2.0 删掉了会话列表快照上的 `current`），面板端点靠它才不会掉进
 * `process.cwd()`（宿主进程目录，一个 git 仓库都没有）。
 */
export function panelAgentSeams(ctx: Context): { resolveParent: (sessionId?: string) => AgentSeam | undefined; sessionCwd: (sessionId?: string) => string | undefined } {
  const agentOf = (sessionId?: string): AgentSeam | undefined => liveAgentFor(ctx, sessionId);
  return {
    resolveParent: agentOf,
    sessionCwd: (sessionId) => sessionCwdOf(agentOf(sessionId), readService<WorkingDirectorySeam>(ctx, 'workingDirectory')),
  };
}
