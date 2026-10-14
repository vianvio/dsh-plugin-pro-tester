/**
 * **修复监督的宿主侧**：拦住"这一轮就这么结束"，催它把每条问题的归宿写完。
 *
 * 判据在 `domain/fix-loop.ts`（什么时候拦/停、催办正文），平台机制在它的文件头
 * （`agent/turn-stopping` 里 steer 一下，这一轮就不会 break；中断永远优先）。
 * 用户口径：只有点过「开始修复」的**那个会话**会被拦；中途中断或继续发消息立刻关闭；别的会话不受影响。
 *
 * ## 两个事件，两种调用约定（2026-10-14 的事故：混了它们，DSH 直接发不出消息）
 *
 * * `agent/turn-stopping` 是 **serial**：监听器只有 payload，返回值只用于 bail——不返回就是"让路"。
 * * `agent/pre-step` 是 **waterfall**（`next: () => Promise<PreStepDecision>` 是**必填参数**）：
 *   **必须调 `next()` 并把决策传回去**。不调 / 返回 `undefined` 会把整条链（含平台内置的
 *   `{kind:'enter', messages}`）否决掉，外层监听拿 `undefined` 去读 `decision.kind`——
 *   "Cannot read properties of undefined (reading 'kind')"，**每个会话每条消息必崩，普通聊天全瘫**。
 *
 * 这里只做**旁路观察**（认出"用户又说话了"去解除监督），不碰决策本体；顺序固定成
 * **`next()` → 判 reject → 观察 → 原样传回**（见 ②）。契约钉在 `test/fix-loop-waterfall.test.ts`。
 */
import type { Context } from '@deepseek-ai/cordis';
import { stopFixWatch, watchingFixLoop, onTurnStopping, userSpokeIn } from '../domain/fix-loop.js';
import { configFlag } from '../persistence/config.js';
import { agentRunOf, type AgentLike, type FixLoopDeps } from './agent-run.js';
import { steerAgent } from './notify.js';
import type { RunStore } from '../persistence/run-store.js';
import { readService } from './services.js';
import { pushEvent } from '../persistence/mutations.js';

export function installFixLoop(ctx: Context, deps: FixLoopDeps): { registered: boolean; reason: string } {
  // cordis 的 `ctx.on` 对 waterfall 事件多传一个 `next`（serial 事件没有它）。
  const on = (ctx as unknown as { on?: (event: string, handler: (payload: never, next?: () => unknown) => unknown) => void }).on;
  if (typeof on !== 'function') return { registered: false, reason: '这个宿主版本没有中间件事件（ctx.on）——修复监督装不上' };

  // ① 该结束时拦一手：只有武装过的那个会话会被 steer。
  on.call(ctx, 'agent/turn-stopping', async (payload: { agent?: AgentLike; turn?: unknown; signal?: AbortSignal }) => {
    if (!deps.enabled()) return;
    const agent = payload?.agent;
    const sessionId = agent?.id;
    const found = await agentRunOf(deps, sessionId);
    if (!found || !watchingFixLoop(found.run)) return;

    const decision = onTurnStopping(found.run, { aborted: payload.signal?.aborted === true, at: Date.now() });
    // skip：不该动手（前提没了、或这条消息不是用户说的）——什么都不做，也不写状态。
    if (decision.kind === 'skip') {
      deps.log('修复监督：这次不动手', { sessionId, skip: decision.skip });
      return;
    }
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
  //
  // 顺序是死的：**`next()` → 判 reject → 观察 → 原样传回**。观察放到前面有两个错：
  // 被拒的消息（`kind:'reject'`）根本没送达却当成"用户又说话了"（误解除监督）；
  // 观察里的读盘还会挡在每条消息前面。平台自己的 pre-step 监听器也是先 `await next()`。
  on.call(ctx, 'agent/pre-step', async (payload: { agent?: AgentLike; messages?: unknown[] }, next?: () => unknown) => {
    if (typeof next !== 'function') {
      // 契约变了。**绝不返回 undefined**：外层监听拿它读 `decision.kind`，每个会话每条消息必崩
      // （2026-10-14 的事故）。退化成平台内置的默认决策——放行这一步，并大声留痕。
      deps.logWarn('修复监督：agent/pre-step 没给 next（宿主契约变了）——放行这条消息，这次不旁路观察', {});
      return { kind: 'enter', messages: Array.isArray(payload?.messages) ? payload.messages : [] };
    }
    const decision = await next();
    // 被拒 = 消息没送达，不算"用户又说话了"。（`next()` 自己抛错不接：那是内层的错，原样往上抛。）
    if ((decision as { kind?: unknown } | undefined)?.kind === 'reject') return decision;

    try {
      const found = deps.enabled() ? await agentRunOf(deps, payload?.agent?.id) : undefined;
      if (found && watchingFixLoop(found.run)) {
        const spoke = userSpokeIn(found.run, Array.isArray(payload?.messages) ? payload.messages : []);
        if (spoke) {
          await found.store.mutate((current) => {
            current.fixLoop = stopFixWatch(current.fixLoop, { reason: 'user-message', note: spoke.note });
            pushEvent(current, 'note', `修复监督关闭：${spoke.note}`, { reason: 'user-message' });
          });
          deps.log('修复监督关闭（用户在同一个会话里继续发消息）', { sessionId: payload?.agent?.id, ...(spoke.messageId ? { messageId: spoke.messageId } : {}) });
        }
      }
    } catch (error) {
      // 监督自己的任何失败只许留痕：绝不让"看消息"这件事把用户的消息弄发不出去。
      deps.logWarn('修复监督：pre-step 里出错了（不影响这步消息的投递）', { error: error instanceof Error ? error.message : String(error) });
    }
    return decision; // 原样传回：不改写、不吞掉、观察失败也不变成 undefined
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
