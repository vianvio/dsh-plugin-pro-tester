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

/** 本插件用到的那一小块 agent 形状：投消息 + 当子代理的父代理。 */
export interface AgentSeam {
  inject(message: unknown): void;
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
