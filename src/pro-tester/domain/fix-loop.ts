/**
 * **修复监督**：只有用户点了「开始修复」的那个会话被"武装"，之后它就不许把这一轮草草结束——
 * 每一条问题要么修掉，要么写回结论（不修 / 需人工确认）。
 *
 * ## 用户拍的口径（2026-10-14）
 *
 * > "只有当用户触发开始修复的时候才会做这个拦截，一旦中间用户中断或者结束之后在同一个会话继续
 * > 发消息，这些拦截机制就要关闭"；"只针对触发开始修复的这个会话，其他会话不能影响"。
 *
 * 所以这份状态机有三条硬约束，全部编码在下面：
 *
 * 1. **只有武装过才拦**（`startFixWatch` 只在「开始修复」成功投递之后调用；没武装的 run 一律 `stop`）；
 * 2. **任何"用户又说话了"的迹象立刻解除**（`onUserMessage`）——包括用户在同一个会话里继续发消息、
 *    以及中断（`onTurnStopping` 收到 `aborted`）；
 * 3. **按 run 隔离**（状态挂在 run 上，run 按会话分文件）——别的会话碰不到。
 *
 * ## 平台侧的着力点（DSH 0.2.0 实查）
 *
 * * 拦截点：中间件事件 `agent/turn-stopping`（"这一轮要结束了"）；在里面 `agent.steer(消息)` 会把消息
 *   塞进 `inbox.next-step`，循环里紧接着的 `if (turnEnds && inbox.nextStep.length === 0) break`
 *   就不会成立 → **它接着干**；紧随其后的 `signal.throwIfAborted()` 又保证了**中断永远优先**
 *   （被 abort 的那一轮，谁也复活不了）。
 * * 解除点：`agent/pre-step`（每步之前能看到这一步的消息），用它认"用户又发了一条"。
 *
 * 这里只放**判断**（纯函数，好在测试里把每条边界钉死）；事件注册与 steer 在 `host/fix-loop.ts`。
 */
import { checklistOf, fixTargets } from './checklist.js';
import type { Run } from './types.js';

/** 修复监督的状态（判据见 `domain/fix-loop.ts`）。 */
/**
 * 为什么会停（**结构化**，不是一句人话）。
 *
 * 界面按它选措辞与颜色、测试按它断言——"解析一句话"是最脆的那种接口（改一个字，读的人全错）。
 * 人话留给 `note`。
 */
export const FIX_LOOP_STOP_REASONS = ['user-message', 'interrupted', 'all-resolved', 'nudge-limit', 'manual'] as const;
export type FixLoopStopReason = (typeof FIX_LOOP_STOP_REASONS)[number];

/**
 * 人话标签：界面显示这个，**不显示代码**（`user-message` 这种东西不该出现在状态栏上）。
 *
 * 就这五条，对应五条真实路径：
 *
 * | 原因 | 什么时候写进去 |
 * | --- | --- |
 * | `user-message` | 你在同一个会话里又发了消息（解除的主要路径）→ 监督关闭，**这一轮照常跑** |
 * | `interrupted` | 你按了停止/中断了那一轮（`signal` 被 abort）→ **这一轮也停了** |
 * | `all-resolved` | 清单里每条都有归宿了（正常收尾）|
 * | `nudge-limit` | 反复催到 20 次上限、清单还是没清空 → 宿主停手，剩下的留给你手动处理 |
 * | `manual` | 你在状态栏芯片上点了「停止监督」→ 只是**不再催**，**这一轮照常跑** |
 */
export const STOP_REASON_LABEL: Record<FixLoopStopReason, string> = {
  'user-message': '会话收到新消息',
  interrupted: '修复被中断',
  'all-resolved': '修复完成',
  'nudge-limit': '催到上限仍没进展',
  manual: '你手动停止了监督',
};

/**
 * "不适用"的原因——**不是**停止原因，两者别混。
 *
 * 用户真问过："`disabled` 是什么？我感觉不会出现"——确实不会：宿主只在"正在盯"时才来问，
 * 而开关关掉时它压根不调用这里，所以这个值从来没被写进过状态。它只是"这次不该动手"的内部理由，
 * 现在单独一套词、单独的判别分支，界面上永远看不到它。
 */
export type FixLoopSkipReason = 'not-watching' | 'not-user-message' | 'own-message';

export interface FixLoopState {
  state: 'watching' | 'finished' | 'stopped';
  /** 从什么时候开始盯的（用户点「开始修复」的时刻）。 */
  watchingSince: number;
  /** 已经拦了几次（每次 steer 算一次；到上限就关，避免顶着用户一直跑）。 */
  nudges: number;
  /** 停下来的结构化原因（还在盯着时没有它）。 */
  stopReason?: FixLoopStopReason;
  /** 人话补充（日志、tooltip、面板那一行用；可以为空）。 */
  note?: string;
  /**
   * 「开始修复」投进去的那条消息 id——**它自己不算"用户又发了一条"**。
   *
   * 那条消息故意用 `source.kind: 'user'` 投递（要被当成用户指令渲染并开一个新回合），
   * 所以解除判据必须能把它认出来排除掉，否则点完立刻就把自己的监督关了。
   */
  ignoreMessageId?: string;
  /** 最近一次拦截时刻。 */
  lastNudgeAt?: number;
}


/**
 * 一个 run 最多拦几次。
 *
 * 硬要求，不是可选项：每次 steer = 一轮新的模型调用（真金白银 + 上下文）。20 次足够把几十条条目
 * 逐条逼出结论；到顶就关掉并**在面板上写清"到上限了"**——绝不静默地一直顶下去。
 */
export const MAX_FIX_NUDGES = 20;

/** 武装（用户点了「开始修复」，且那条消息已经投出去）。`ignoreMessageId` 是刚投的那条。 */
export function startFixWatch(input: { at: number; ignoreMessageId?: string }): FixLoopState {
  return {
    state: 'watching',
    watchingSince: input.at,
    nudges: 0,
    note: '用户点了「开始修复」：这一轮每条问题都要有归宿（修掉 / 写回结论）',
    ...(input.ignoreMessageId ? { ignoreMessageId: input.ignoreMessageId } : {}),
  };
}

/** 关掉（并说清为什么）。已经关掉的保持原文案，不被后来的事件覆盖。 */
export function stopFixWatch(
  current: FixLoopState | undefined,
  input: { reason: FixLoopStopReason; note: string },
  state: 'finished' | 'stopped' = 'stopped',
): FixLoopState {
  if (!current || current.state !== 'watching') {
    return current ?? { state: 'stopped', watchingSince: 0, nudges: 0, stopReason: input.reason, note: input.note };
  }
  return { ...current, state, stopReason: input.reason, note: input.note };
}

/** 这份 run 现在该不该被拦（没武装过一律不拦）。 */
export function watchingFixLoop(run: Run): boolean {
  return run.fixLoop?.state === 'watching';
}

/** 还没归宿的条目（判据复用清单那一份：待检查 / 仍未修复 / 场景已变）。 */
export function pendingFixItems(run: Run): { id: string; title: string; where?: string }[] {
  return fixTargets(run).map((item) => ({ id: item.finding.id, title: item.finding.title, ...(item.finding.where ? { where: item.finding.where } : {}) }));
}

export type FixLoopDecision =
  /** 该拦：把 `text` 交给 agent.steer，然后 nudges + 1。 */
  | { kind: 'steer'; text: string; pending: number }
  /** 全部有归宿：放行，并且关掉监督（可以顺带让它收尾/汇总）。 */
  | { kind: 'finish'; text: string; reason: Extract<FixLoopStopReason, 'all-resolved'>; note: string }
  /** 要停：写状态、不再拦（中断 / 到上限）。 */
  | { kind: 'stop'; reason: FixLoopStopReason; note: string }
  /** 不该动手：什么都不做，也不写状态（没在盯 / 这条消息不是用户说的）。 */
  | { kind: 'skip'; skip: FixLoopSkipReason; note: string };

/**
 * 「这一轮要结束了」时的判断。
 *
 * 顺序是有讲究的：**先看中断**（用户按了停止 → 立刻解除，绝不再 steer），再看有没有活干，
 * 再看上限。反过来写就会出现"用户停了、我们还在催"这种事。
 */
export function onTurnStopping(run: Run, input: { aborted: boolean; at: number }): FixLoopDecision {
  if (!watchingFixLoop(run)) return { kind: 'skip', skip: 'not-watching', note: '这次修复没有开监督（没点过「开始修复」）' };
  if (input.aborted) return { kind: 'stop', reason: 'interrupted', note: '用户中断了这一轮：监督关闭' };

  const pending = pendingFixItems(run);
  if (!pending.length) {
    return {
      kind: 'finish',
      reason: 'all-resolved',
      note: '所有条目都有归宿了：监督关闭',
      text: '【测试专家】清单里每一条都已经有归宿（修好 / 不修 / 需人工确认），可以收尾了：把这次怎么处理的逐条说清，并说明有没有牵连到别的条目。',
    };
  }
  const nudges = run.fixLoop?.nudges ?? 0;
  if (nudges >= MAX_FIX_NUDGES) {
    return { kind: 'stop', reason: 'nudge-limit', note: `已经拦了 ${MAX_FIX_NUDGES} 次（到上限）：监督关闭，剩下的条目留在清单里等你手动处理` };
  }

  return { kind: 'steer', pending: pending.length, text: nudgeText(pending, nudges + 1) };
}

/**
 * 该拦的时候说什么。
 *
 * 三条都必须写在正文里（缺一条这个机制就会变成"顶着用户跑"）：**逐条点名**（还剩哪几条）、
 * **两条出路都合法**（修不掉就写回"不修（理由）"/"需人工确认（要人做什么）"，不许硬编）、
 * **明确说这是自动催办**（否则模型以为自己被用户催了，会去猜用户意图）。
 */
export function nudgeText(pending: { id: string; title: string; where?: string }[], attempt: number): string {
  const listed = pending
    .slice(0, 20)
    .map((item) => `- ${item.title}${item.where ? `（${item.where}）` : ''} · ${item.id}`)
    .join('\n');
  return [
    `【测试专家】这一轮还不能结束：清单里还有 ${pending.length} 条没有归宿（自动催办第 ${attempt} 次，不是用户发的消息）。`,
    '',
    listed,
    ...(pending.length > 20 ? [`（还有 ${pending.length - 20} 条没列，完整清单在报告里）`] : []),
    '',
    '每条都必须落到下面三种之一，**不许留在"待检查/仍未修复/场景已变"上就结束**：',
    '1. **修掉**：改代码，并说清改的是哪一处、为什么这样改；',
    '2. **不修**：用 `tester_resolve` 写回 `wontfix`，理由必须具体（为什么这条不值得修 / 代价在哪）；',
    '3. **需人工确认**：用 `tester_resolve` 写回 `manual`，写清"要人做什么决定、看哪个文件/哪一行"。',
    '',
    '改完继续做下一条，直到清单里没有未归宿的条目为止。',
  ].join('\n');
}

/**
 * 「用户又发了一条消息」时的判断——这是解除监督的**主要**路径。
 *
 * 认法：`role === 'user'` 且 `source.kind === 'user'`（真正的用户输入），且**不是**我们刚投的那条
 * 「开始修复」（它同样是 `kind: 'user'`，所以要按 id 排除掉）。我们自己的催办用的是
 * `source.kind: 'pro-tester-fix-loop'`，天然不在此列。
 */
export function onUserMessage(run: Run, message: { id?: string; role?: string; source?: { kind?: string } }): FixLoopDecision {
  if (!watchingFixLoop(run)) return { kind: 'skip', skip: 'not-watching', note: '这次修复没有开监督' };
  if (message.source?.kind !== 'user') return { kind: 'skip', skip: 'not-user-message', note: '不是用户消息（我们自己的催办/系统注入）' };
  if (run.fixLoop?.ignoreMessageId && message.id === run.fixLoop.ignoreMessageId) {
    return { kind: 'skip', skip: 'own-message', note: '这是「开始修复」自己投进去的那条，不算用户又说话' };
  }
  return { kind: 'stop', reason: 'user-message', note: '用户又在同一个会话里发了消息：监督关闭（不再拦截）' };
}

/**
 * 面板上那一行"监督现在什么状态"（纯文案，`undefined` = 这份 run 从来没开过监督）。
 *
 * 为什么必须显示出来：这套拦截是**看不见的**——它只在轮到"要结束了"时动手。没有这一行，用户既不知道
 * 它在工作，也分不清"没拦"是因为"做完了"还是因为"根本没生效"（平台事件名是内部 API，换版本可能变）。
 */
export function fixLoopLabel(run: Run): string | undefined {
  const loop = run.fixLoop;
  if (!loop) return undefined;
  if (loop.state === 'watching') {
    return `修复监督进行中：已拦 ${loop.nudges} 次，还剩 ${pendingFixItems(run).length} 条没归宿（每条要么修掉，要么用 tester_resolve 写回"不修 / 需人工确认"）。你在本会话里再发消息、或按停止，监督立刻关闭。`;
  }
  const why = loop.stopReason ? STOP_REASON_LABEL[loop.stopReason] : (loop.note ?? '');
  return `修复监督${loop.state === 'finished' ? '已收尾' : '已停止'}：${why}`;
}

/**
 * 读盘时的正常化：**只认这三个值**，别的一律当作"没开监督"。
 *
 * 为什么不去兼容改名前的 `armed / done / off`（用户口径：不用兼容）：这套状态的名字换过一次
 * （`armed` 是"军械"味，说不清它在干什么），而**旧状态本身也没有保留价值**——一份停了几天的 run
 * 上写着"正在盯"只会让人以为它还在工作。认不出来的值就当作没开监督：面板不显示那一行，也不会拦人。
 */
export function normalizeFixLoop(raw: unknown): FixLoopState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const state = value.state;
  if (state !== 'watching' && state !== 'finished' && state !== 'stopped') return undefined;
  return {
    state,
    watchingSince: typeof value.watchingSince === 'number' ? value.watchingSince : 0,
    nudges: typeof value.nudges === 'number' ? value.nudges : 0,
    ...(typeof value.stopReason === 'string' ? { stopReason: value.stopReason as FixLoopStopReason } : {}),
    ...(typeof value.note === 'string' ? { note: value.note } : {}),
    ...(typeof value.ignoreMessageId === 'string' ? { ignoreMessageId: value.ignoreMessageId } : {}),
    ...(typeof value.lastNudgeAt === 'number' ? { lastNudgeAt: value.lastNudgeAt } : {}),
  };
}
