/**
 * 「开始修复」的投递口：把待检查清单作为**一条用户消息**投进那个会话。
 *
 * DSH 的正式路径：`agents` 服务 → 会话的 live agent → `agent.inject(createUserMessage(...))`
 * （消息会进会话的持久记录，所以内容要精炼——它是工单，不是报告的副本）。
 *
 * 读服务一律走 `ctx.get`（注入无关的安全读法）；拿不到 agent 就**如实返回原因**，
 * 面板把它显示出来，而不是让按钮看起来点成功了。
 */
import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { readService } from './services.js';

/** 这次注入在会话记录里的段落名（同名 snapshot 会替换，不会越积越多）。 */
export const CHECKLIST_SECTION = 'pro-tester-checklist';

interface AgentSeam {
  inject(message: unknown): void;
}

interface AgentsSeam {
  get(id: unknown): AgentSeam | undefined;
  roots?(): AgentSeam[];
}

export type NotifyResult = { ok: true } | { ok: false; reason: string };

export function notifyMainSession(ctx: Context, sessionId: string | undefined, text: string): NotifyResult {
  const agents = readService<AgentsSeam>(ctx, 'agents');
  if (!agents?.get) return { ok: false, reason: '这台宿主没有 agents 服务：无法把清单投进主对话。' };
  // 面板从会话里打开时用它的 id；从设置页打开时（没有会话）只有一个根 agent 才敢猜。
  const target = (sessionId ? agents.get(SessionId(sessionId)) : undefined) ?? (agents.roots?.().length === 1 ? agents.roots!()[0] : undefined);
  if (!target?.inject) return { ok: false, reason: '主对话不在内存里：先打开要修复的那个会话，再从它的面板上点。' };
  target.inject(
    createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'plugin', plugin: 'dsh-plugin-pro-tester', form: 'snapshot', sections: [{ name: CHECKLIST_SECTION, text }] },
    }),
  );
  return { ok: true };
}
