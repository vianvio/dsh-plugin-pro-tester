/**
 * 把修复进度**变成状态条插件里的一个「段」**（`dsh-plugin-status-bar` 的 `inputStatusBar` 服务）。
 *
 * ## 为什么改成注册段，而不是自己往 `conversation.input.dock` 里塞一个芯片
 *
 * 那个坑位（`conversation.input.dock`）是**状态条容器**的地盘：容器插件（`dsh-plugin-status-bar`）
 * 在那里维护一条比输入卡片略窄、居中的横条，并把"段"的注册面开放给别的插件。我们自己往里塞一个元素，
 * 结果是两条东西并排（且不跟随它的几何与主题）——所以正确的接法是注册一个段。
 *
 * 判据仍然只有一份：段的文案与色调**全部从 `pro-tester/watch` 的结构化摘要推出来**（`segmentOf`），
 * 不在界面里重算"还剩几条"。
 *
 * 这一层只放**纯映射**（好在测试里把每种状态钉死）；真正的 `register/update` 调用在 `client.tsx`
 * （那里才拿得到 `ctx` 与容器服务）。
 */
import { STOP_REASON_LABEL, type FixLoopStopReason } from '../domain/fix-loop.js';

/** 修复进度轮询间隔（ms）：状态条段与兜底芯片共用同一份常量。 */
export const WATCH_POLL_MS = 5000;

/** 与宿主 `domain/fix-watch.ts` 的 `FixWatchSummary` 同形（客户端不 import 宿主代码）。 */
export interface WatchSummary {
  state: 'watching' | 'finished' | 'stopped';
  since: number;
  nudges: number;
  pending: number;
  total: number;
  items: { id: string; title: string; where?: string }[];
  stopReason?: FixLoopStopReason;
  note?: string;
}

/**
 * **状态条容器的色调词汇表**（`dsh-plugin-status-bar` 的段 API 认这几个值）。
 *
 * 单独具名有一个实际原因：`'running'` 在这里是**界面的色调**，与 `domain/run.ts` 里"任务在跑"那个
 * 状态完全是两回事——守卫（`architecture-duplication`）扫 `'queued' / 'running'` 字面量时会把这一行
 * 当成"又写了一份在跑判据"。具名之后守卫能按名字精确放行，而不是把规则放宽（放宽就没人挡得住了）。
 */
export type SegmentTone = 'idle' | 'running' | 'pass' | 'warn' | 'fail';

/** 容器认的段形状（见 `dsh-plugin-status-bar` 的 README：register(item)）。 */
export interface WatchSegmentItem {
  id: string;
  order: number;
  align: 'start';
  label: string;
  status: string;
  tone: SegmentTone;
  dot: boolean;
}

/**
 * 摘要 → 段。`undefined` = **没有修复**（不注册段；容器在没有段时整条不渲染，正好）。
 *
 * 口径是"修复"不是"监督"：用户只需要知道**修复开始了 / 完成了**。
 */
export function segmentOf(summary: WatchSummary | null, broken = '', seenFix = false): WatchSegmentItem | undefined {
  if (broken && !summary) {
    // 读不到宿主状态**且这次会话里确实见过修复**才说——否则"还没开始修复"会被显示成故障
    //（真踩过：容器上线时第一次读还没回来，`?? BROKEN_SEGMENT` 就把一段红字永久挂上了）。
    return seenFix ? { ...BROKEN_SEGMENT, status: broken.slice(0, 40) } : undefined;
  }
  if (!summary) return undefined;
  if (summary.state === 'watching') {
    return { id: 'pro-tester-fix', order: 30, align: 'start', label: '修复中', status: `剩 ${summary.pending}/${summary.total}`, tone: 'running', dot: true };
  }
  if (summary.state === 'finished') {
    return { id: 'pro-tester-fix', order: 30, align: 'start', label: '修复完成', status: '', tone: 'pass', dot: true };
  }
  const why = (summary.stopReason && STOP_REASON_LABEL[summary.stopReason]) ?? summary.note ?? '';
  return { id: 'pro-tester-fix', order: 30, align: 'start', label: '修复已停', status: why, tone: 'idle', dot: true };
}

/**
 * 读不到宿主状态时的段（只在**见过修复**之后才用得上：没有修复就没有"进度"可读不到）。
 */
export const BROKEN_SEGMENT: WatchSegmentItem = {
  id: 'pro-tester-fix',
  order: 30,
  align: 'start',
  label: '修复进度读不到',
  status: '宿主半没重启？',
  tone: 'fail',
  dot: true,
};
