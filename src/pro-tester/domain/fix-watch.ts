/**
 * **结构化的监督状态**（状态栏芯片、面板那一行、端点回执都读这一份）。
 *
 * 从 `fix-loop.ts` 拆出来：那边是**状态机**（什么时候拦、什么时候停），这边是**给界面的数据**
 * （还剩几条、都在哪、拦了几次、上限多少）——界面只依赖这份形状，不需要懂判定规则。
 *
 * 为什么不让界面自己拼：状态栏要"一眼看懂 + 点开有细节"，靠解析一句人话拼不出来（所以 `why` 换成了
 * `stopReason` + `note`）；而"还剩几条"只能有一处算法——各处各算一遍就会出现
 * "面板说剩 2、状态栏说剩 3"。
 */
import { NO_PROGRESS_LIMIT, pendingFixItems } from './fix-loop.js';
import { checklistOf } from './checklist.js';
import type { FixLoopState, FixLoopStopReason } from './fix-loop.js';
import type { Run } from './types.js';

/**
 * **结构化**的监督状态：状态栏那个芯片、面板那一行、端点回执全读这一份。
 *
 * 为什么不让界面自己拼：状态栏要"一眼看懂 + 点开有细节"，靠解析一句人话拼不出来（也因此
 * `FixLoopState.why` 换成了 `stopReason` + `note`）。这里把"还剩几条、都在哪、总共几条、上限多少"
 * 一次性算好——**判据只有这一份**，面板与状态栏不各算一遍（两处各算一遍就会出现"面板说剩 2、状态栏说剩 3"）。
 */
export interface FixWatchSummary {
  state: FixLoopState['state'];
  /** 从什么时候开始盯的（状态栏显示"盯了多久"）。 */
  since: number;
  /** 已经拦了几次（每次拦 = 一轮模型调用）。 */
  nudges: number;
  /** 连着几次催完没有推进（到 `noProgressLimit` 就停手）。 */
  stalled: number;
  /** 连着几次没推进就停手（判据的唯一来源在 `fix-loop.ts`）。 */
  noProgressLimit: number;
  /** 还剩几条没归宿（实时从清单算）。 */
  pending: number;
  /** 清单里一共几条（"剩 2/9"要读得出量级）。 */
  total: number;
  /** 没归宿的那几条（状态栏点开就看这个，不用再问一次宿主）。 */
  items: { id: string; title: string; where?: string }[];
  /** 停下来的结构化原因（还在盯着时没有）。 */
  stopReason?: FixLoopStopReason;
  /** 人话补充。 */
  note?: string;
}

/** 这一份 run 的监督状态；从来没开过监督就是 `undefined`（状态栏据此决定要不要显示芯片）。 */
export function fixWatchSummary(run: Run): FixWatchSummary | undefined {
  const loop = run.fixLoop;
  if (!loop) return undefined;
  const items = pendingFixItems(run);
  return {
    state: loop.state,
    since: loop.watchingSince,
    nudges: loop.nudges,
    stalled: loop.stalled,
    noProgressLimit: NO_PROGRESS_LIMIT,
    pending: items.length,
    total: checklistOf(run).length,
    items,
    ...(loop.stopReason ? { stopReason: loop.stopReason } : {}),
    ...(loop.note ? { note: loop.note } : {}),
  };
}

