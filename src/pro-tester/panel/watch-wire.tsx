/**
 * 把修复进度接到**状态条容器**（`dsh-plugin-status-bar` 的 `inputStatusBar` 服务）上；
 * 容器不在时退回"自己往 `conversation.input.dock` 放一个芯片"。
 *
 * ## 为什么要两条路（而不是只认容器）
 *
 * 用户口径：依赖里加上 `dsh-plugin-status-bar`，安装时一起装上——但它**仍然是可选件**：
 * 插件生态里少一个同伴就整个加载不了，是最糟的一种耦合（这台宿主上还会出现"装了测试专家但什么
 * 都没有"）。所以：容器在 → 注册**段**（跟着它的几何、主题、分隔线走）；容器不在 → 用我们自己的
 * 芯片兜底，功能不缺。
 *
 * ## 时序
 *
 * 容器在 profile 的 bundles 里排在**我们之后**，所以 `apply` 那一刻它常常还没上线。做法是：
 * 先注册兜底芯片（`slots.inject` 会在槽位可用时才注册）；一旦 `inputStatusBar` 服务出现
 * （`ctx.inject` 回调），**立刻撤掉兜底芯片**并改注册段——任何时候都只有一个东西在显示。
 *
 * 轮询在这里（5 秒一次，只回几百字节的结构化摘要）；容器那侧的 `update(id, patch)` 负责刷新段的文案。
 */
import type React from 'react';
import { BROKEN_SEGMENT, segmentOf, type WatchSegmentItem, type WatchSummary } from './watch-segment.js';
import { FixWatchMenu } from './watch-menu.js';

/** 容器段 API 里我们用到的那一小块（`dsh-plugin-status-bar` 的 `inputStatusBar`）。 */
interface InputStatusBarApi {
  register(item: WatchSegmentItem & { menu?: unknown }): () => void;
  update(id: string, patch: Partial<WatchSegmentItem>): boolean;
}

interface ClientCtx {
  get?: (name: string) => unknown;
  inject?: (names: string[], callback: (scope: { inputStatusBar: InputStatusBarApi; effect: (fn: () => unknown) => void }) => void) => void;
  effect?: (fn: () => unknown) => void;
}

const POLL_MS = 5000;

/** 容器上线了就返回它的段 API（读不到就当没有，不影响加载）。 */
export function statusBarApiOf(ctx: ClientCtx): InputStatusBarApi | undefined {
  try {
    const api = ctx.get?.('inputStatusBar') as InputStatusBarApi | undefined;
    return api && typeof api.register === 'function' ? api : undefined;
  } catch {
    return undefined;
  }
}

export interface WatchWiring {
  /** 容器出现时调用（撤兜底、注册段）。 */
  attachToContainer(api: InputStatusBarApi): void;
}

/**
 * 接好两条路。`registerFallback` 由调用方给（客户端入口里是 `slots.register` 那一句），
 * 返回一个注销函数——容器上线时我们会调用它。
 */
export function wireWatch(input: {
  ctx: ClientCtx;
  call: (endpoint: string, payload?: unknown) => Promise<unknown>;
  registerFallback: () => () => void;
}): WatchWiring {
  let disposeFallback: (() => void) | undefined;
  let disposeSegment: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let last: WatchSummary | null = null;
  let broken = '';
  /** 最近一次算出来的段（容器上线时用它做初值，省一次等待）。 */
  let lastSegment: WatchSegmentItem | undefined;
  let segmentFor: InputStatusBarApi | undefined;

  const read = async (): Promise<void> => {
    try {
      last = (await input.call('pro-tester/watch')) as WatchSummary | null;
      broken = '';
    } catch (failure) {
      broken = failure instanceof Error ? failure.message : String(failure);
    }
  };

  const attachToContainer = (api: InputStatusBarApi): void => {
    // 容器来了：先撤掉自己的兜底芯片（否则同一个位置上会有两份东西）。
    disposeFallback?.();
    disposeFallback = undefined;
    disposeSegment?.();
    segmentFor = api;
    const item = segmentOf(last, broken) ?? lastSegment ?? BROKEN_SEGMENT;
    disposeSegment = api.register({ ...item, menu: () => <FixWatchMenu call={input.call as never} /> });
  };

  // ① 兜底：槽位一可用就注册（容器若已经在，下面第 ② 步会立刻把它撤掉）。
  if (!statusBarApiOf(input.ctx)) disposeFallback = input.registerFallback();

  // ② 容器：现在有就接上；没有就等它上线（`inject` 回调只在服务真的出现时跑）。
  const existing = statusBarApiOf(input.ctx);
  if (existing) attachToContainer(existing);
  else {
    input.ctx.inject?.(['inputStatusBar'], (scope) => {
      attachToContainer(scope.inputStatusBar);
      scope.effect(() => () => {
        disposeSegment?.();
        disposeSegment = undefined;
      });
    });
  }

  // ③ 轮询：段的文案与色调跟着摘要走（没有段就只更新手里的数据，等容器上线时用）。
  //
  // 计时器**必须挂在生命周期上**（`ctx.effect` 的返回值就是它的注销函数）：一是插件卸载时不能留
  // 一个野计时器；二是测试里 apply 一个假 ctx 时不该因为"进程被计时器拽住"而永远退出不了
  //（真踩过：整套测试挂住十分钟）。宿主没给 `effect` 就不轮询——那时也不会有段。
  input.ctx.effect?.(() => {
    timer = setInterval(() => {
      void read().then(() => {
        const next = segmentOf(last, broken);
        if (!next) return;
        if (disposeSegment) segmentFor?.update(next.id, next);
        else lastSegment = next;
      });
    }, POLL_MS);
    void read();
    return () => {
      if (timer) clearInterval(timer);
      timer = undefined;
    };
  });

  return { attachToContainer };
}
