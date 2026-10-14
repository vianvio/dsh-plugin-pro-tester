/**
 * **修复监督的宿主侧**：拦住"这一轮就这么结束"，催它把每条问题的归宿写完。
 *
 * 判据在 `domain/fix-loop.ts`（什么时候拦/停、催办正文），平台机制在它的文件头
 * （`agent/turn-stopping` 里 steer 一下，这一轮就不会 break；中断永远优先）。
 * 用户口径：只有点过「开始修复」的**那个会话**会被拦；中途中断或继续发消息立刻关闭；别的会话不受影响。
 */
import type { Context } from '@deepseek-ai/cordis';
import { stopFixWatch, watchingFixLoop, onTurnStopping, onUserMessage } from '../domain/fix-loop.js';
import { configFlag } from '../persistence/config.js';
import { steerAgent } from './notify.js';
import { readService } from './services.js';
import type { Run } from '../domain/types.js';
import type { RunStore } from '../persistence/run-store.js';
import { pushEvent } from '../persistence/mutations.js';

interface AgentLike {
  id?: string;
  steer?(message: unknown): void;
  followup?(message: unknown): void;
}

export interface FixLoopDeps {
  /** 按会话取那份 run（与面板、工具同一条路）。 */
  storeFor: (sessionId?: string) => RunStore;
  /** 现取 agents 服务（可能没有）。 */
  agents: () => { get(id: string): unknown } | undefined;
  log: (message: string, data?: Record<string, unknown>) => void;
  logWarn: (message: string, data?: Record<string, unknown>) => void;
  /** 这个开关整体关掉时，什么都不做（默认开；见 `persistence/config.ts` 的 `fixLoop`）。 */
  enabled: () => boolean;
}

async function runOf(deps: FixLoopDeps, sessionId: string | undefined): Promise<{ store: RunStore; run: Run } | undefined> {
  if (!sessionId) return undefined;
  try {
    const store = deps.storeFor(sessionId);
    await store.load();
    const run = store.current();
    return run ? { store, run } : undefined;
  } catch (error) {
    deps.logWarn('修复监督读不到那份 run（这次不拦）', { sessionId, error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

export function installFixLoop(ctx: Context, deps: FixLoopDeps): { registered: boolean; reason: string } {
  const on = (ctx as unknown as { on?: (event: string, handler: (payload: never, next?: never) => unknown) => void }).on;
  if (typeof on !== 'function') return { registered: false, reason: '这个宿主版本没有中间件事件（ctx.on）——修复监督装不上' };

  // ① 该结束时拦一手：只有武装过的那个会话会被 steer。
  on.call(ctx, 'agent/turn-stopping', async (payload: { agent?: AgentLike; turn?: unknown; signal?: AbortSignal }) => {
    if (!deps.enabled()) return;
    const agent = payload?.agent;
    const sessionId = agent?.id;
    const found = await runOf(deps, sessionId);
    if (!found || !watchingFixLoop(found.run)) return;

    const decision = onTurnStopping(found.run, { aborted: payload.signal?.aborted === true, at: Date.now() });
    if (decision.kind === 'stop') {
      await found.store.mutate((current) => {
        current.fixLoop = stopFixWatch(current.fixLoop, { reason: decision.reason, note: decision.note });
        pushEvent(current, 'note', `修复监督关闭：${decision.note}`, { reason: decision.reason });
      });
      deps.log('修复监督关闭', { sessionId, reason: decision.reason, note: decision.note });
      return;
    }

    if (decision.kind === 'finish') {
      await found.store.mutate((current) => {
        current.fixLoop = stopFixWatch(current.fixLoop, { reason: decision.reason, note: decision.note }, 'finished');
        pushEvent(current, 'note', `修复监督：${decision.note}`, { reason: decision.reason });
      });
      steerAgent(agent, decision.text, NUDGE_SOURCE, deps.logWarn);
      return;
    }

    // steer：把"还剩哪些、两条出路"直接摆到它面前，然后记一笔（面板上看得到拦了几次）。
    const attempt = (found.run.fixLoop?.nudges ?? 0) + 1;
    await found.store.mutate((current) => {
      current.fixLoop = {
        ...(current.fixLoop ?? { state: 'watching', watchingSince: Date.now(), nudges: 0 }),
        nudges: attempt,
        lastNudgeAt: Date.now(),
      };
      pushEvent(current, 'note', `修复监督第 ${attempt} 次拦截：还有 ${decision.pending} 条没有归宿`, { pending: decision.pending, attempt });
    });
    steerAgent(agent, decision.text, NUDGE_SOURCE, deps.logWarn);
  });

  // ② 用户一说话就解除（含"中断之后在同一个会话继续发消息"）。
  on.call(ctx, 'agent/pre-step', async (payload: { agent?: AgentLike; messages?: unknown[] }) => {
    if (!deps.enabled()) return;
    const sessionId = payload?.agent?.id;
    const found = await runOf(deps, sessionId);
    if (!found || !watchingFixLoop(found.run)) return;

    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    for (const message of messages) {
      const shaped = message as { id?: string; role?: string; source?: { kind?: string } };
      const decision = onUserMessage(found.run, shaped);
      // 只有"这确实是用户又说话了"才解除；我们自己的催办/系统注入不解除。
      // 只认"用户又说话了"这一条原因：别的 stop（我们自己的消息、跟自己无关）不该解除。
      if (decision.kind === 'stop' && decision.reason === 'user-message') {
        await found.store.mutate((current) => {
          current.fixLoop = stopFixWatch(current.fixLoop, { reason: decision.reason, note: decision.note });
          pushEvent(current, 'note', `修复监督关闭：${decision.note}`, { reason: decision.reason });
        });
        deps.log('修复监督关闭（用户在同一个会话里继续发消息）', { sessionId, messageId: shaped.id });
        return;
      }
    }
  });

  return { registered: true, reason: '修复监督已装上（只在点了「开始修复」的那个会话里生效）' };
}

/** 把话递给 agent：优先 steer（下一步就看得见），退而 followup，再退 inject。 */

/** 装配用的入口：把"读服务 + 读开关 + 留痕"绑好（`install.ts` 保持只剩一行调用）。 */
export function installFixLoopFor(
  ctx: Context,
  input: {
    storeFor: (sessionId?: string) => RunStore;
    diag: { info: (kind: string, message: string, data?: Record<string, unknown>) => void; warn: (kind: string, message: string, data?: Record<string, unknown>) => void };
  },
): { registered: boolean; reason: string } {
  return installFixLoop(ctx, {
    storeFor: input.storeFor,
    agents: () => readService(ctx, 'agents'),
    log: (message, data) => input.diag.info('fix-loop', message, data),
    logWarn: (message, data) => input.diag.warn('fix-loop', message, data),
    // 默认**开**：它只在点过「开始修复」的那个会话里生效；设置页可关（`fixLoop`）。
    enabled: () => configFlag('DSH_PRO_TESTER_FIX_LOOP', 'fixLoop', true),
  });
}

/** 催办消息的 source（见 `notify.ts` 的 `steerAgent`：必须是自定义 kind，不能被当成用户消息）。 */
const NUDGE_SOURCE = { kind: 'pro-tester-fix-loop' } as const;
