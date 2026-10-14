/**
 * 「开始修复」的投递口：把待检查清单作为**一条用户消息**投进那个会话，并**唤醒它开始干活**。
 *
 * ## 为什么是 `source.kind: 'user'`，不是 `kind: 'plugin'`
 *
 * 面板上的「开始修复」是**用户按的**：清单投进去之后，要以"用户输入"的样子出现在会话里，并开一个新回合。
 * 用 `kind: 'plugin'`（哪怕带 `form: 'snapshot'`）投出去，DSH 会把它渲染成一条折叠的
 * 「上下文注入 · dsh-plugin-pro-tester」——用户看到的是一块系统塞进来的上下文，而不是一条让它**开始干活**
 * 的指令（真反馈：点完只有上下文注入，"应该是作为输入触发对话启动"）。
 * `MessageSourceMap` 的两根轴是分开的（`kind` = 谁产生的，`form` = 什么东西），这里要的正是 `user`。
 *
 * ## 为什么不是 `agent.inject()`
 *
 * DSH 的 Agent 上有好几个投递口，语义差得很远：
 *
 * * `inject(message)` —— 只把消息挂进收件箱的 `next-step` 格子，**不唤醒**。会话闲着的时候它就
 *   静静躺着。2026-10-02 的现场正是这样：用户点「开始修复」，23:08:35 日志里出现
 *   `agent/inbox/spliced {target:'next-step'}`，然后**什么都没发生**——直到 23:08:56 用户自己发了一条
 *   消息才把它顺手带出来。用户看到的就是"点了没反应"。
 * * `followup(message)` —— 排一个**独立的后续回合并唤醒驱动**："The item becomes the sole ordinary
 *   message of its own turn."。这正是「开始修复」要的：清单变成一单活，模型现在就接着干。
 * * `send(message, target, wakeup)` —— 显式版本：目标格子 + 是否允许唤醒。
 *
 * 所以优先级是 `followup` → `send(…, 'next-turn', true)` → `inject`（最后这个只是为了在缺 API 的宿主上
 * **至少把话带到**，同时如实告诉面板"它不会自己醒"）。
 *
 * 读服务一律走 `ctx.get`（注入无关的安全读法）；拿不到 agent 就**如实返回原因**，
 * 面板把它显示出来，而不是让按钮看起来点成功了。
 *
 * "哪个 agent"这件事不在本文件里回答：找法是 `agents.ts` 的 `liveAgentFor`，与「派探针」共用一份
 * （两处各写一遍，迟早会出现"修复投得进去、探针挂错会话"这种只有一处对的情况）。
 */
import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { agentsOf, liveAgentFor } from './agents.js';
import type { Run } from '../domain/types.js';
import type { RunStore } from '../persistence/run-store.js';

/** 本插件用到的那一小块投递面：三个投递口按上面的优先级择一。 */
interface DeliverySeam {
  followup?(message: unknown): void;
  send?(message: unknown, target: 'next-turn', wakeup: boolean): void;
  inject?(message: unknown): void;
}

export type NotifyResult = { ok: true; woke: boolean; messageId?: string } | { ok: false; reason: string };

export function notifyMainSession(ctx: Context, sessionId: string | undefined, text: string): NotifyResult {
  if (!agentsOf(ctx)) return { ok: false, reason: '这台宿主没有 agents 服务：无法把清单投进主对话。' };
  // 这里允许"只有一个根 agent 就投给它"：投消息猜错只是投给了一个人；派探针猜错会跑错工作区，
  // 所以那条路不猜（见 agents.ts）。
  const target = liveAgentFor(ctx, sessionId, { guessSoleRoot: true }) as DeliverySeam | undefined;
  if (!target) return { ok: false, reason: '主对话不在内存里：先打开要修复的那个会话，再从它的面板上点。' };

  const message = createUserMessage({
    content: [{ type: 'text', text }],
    // **用户消息**：按钮是用户按的，模型要把它当成一条"让我开始干活"的输入（见文件头）。
    source: { kind: 'user' },
  });
  // 消息 id 要带回去：修复监督靠它把这条（同样是 `kind: 'user'`）与"用户后来又说话"分开，
  // 否则点完「开始修复」的那一刻就把自己的监督关掉了（见 domain/fix-loop.ts 的 ignoreMessageId）。
  const messageId = (message as { id?: string }).id;
  try {
    if (target.followup) {
      target.followup(message);
      return { ok: true, woke: true, ...(messageId ? { messageId } : {}) };
    }
    if (target.send) {
      target.send(message, 'next-turn', true);
      return { ok: true, woke: true, ...(messageId ? { messageId } : {}) };
    }
    if (target.inject) {
      target.inject(message);
      return { ok: true, woke: false, ...(messageId ? { messageId } : {}) };
    }
  } catch (error) {
    return { ok: false, reason: `投递失败：${error instanceof Error ? error.message : String(error)}` };
  }
  return { ok: false, reason: '这个会话的 agent 上没有可用的投递口（followup / send / inject）——宿主版本对不上。' };
}

/**
 * 往一个 agent **程序化**投一条消息（催办/提醒之类，不是用户在说话）。
 *
 * 从 `host/fix-loop.ts` 搬来的：这里本来就是"投递到主对话"的家，而"投哪、怎么投、投不出去怎么报"
 * 在同一处才不会有第二套说法。区别只在于**优先级**与 **source**：
 *
 * * 优先 `steer`（下一步就看得见，修复监督要的就是"这一轮别结束"），退 `followup`，再退 `inject`；
 * * `source` 必须是**自定义** kind：修复监督的解除规则是"用户又说话就关闭"，催办若伪装成
 *   `kind: 'user'`，点完「开始修复」的第一条催办就会把监督自己关掉。`MessageSourceMap` 是封闭的、
 *   没给插件留位置，所以照平台自己的钩子桥（`dsh-hooks-claude-code` 用 `{kind:'hooks-claude-code'}`）
 *   的先例走；整段 try/catch 兜底（将来严格校验时最坏是投不出去 + 一行日志）。
 */
export type SteerSource = { kind: string };

export function steerAgent(
  agent: { steer?(message: unknown): void; followup?(message: unknown): void } | undefined,
  text: string,
  source: SteerSource,
  logWarn?: (message: string, data?: Record<string, unknown>) => void,
): boolean {
  const message = createUserMessage({ content: [{ type: 'text', text }], source: source as never });
  try {
    if (agent?.steer) {
      agent.steer(message);
      return true;
    }
    if (agent?.followup) {
      agent.followup(message);
      return true;
    }
    logWarn?.('这个 agent 上没有可用的投递口（steer/followup）', { source: source.kind });
    return false;
  } catch (error) {
    logWarn?.('程序化投递失败', { source: source.kind, error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}
