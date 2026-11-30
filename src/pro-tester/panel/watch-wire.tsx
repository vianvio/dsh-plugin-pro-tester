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
import { segmentOf, WATCH_POLL_MS, type WatchSegmentItem, type WatchSummary } from './watch-segment.js';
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

/** 容器上线了就返回它的段 API（读不到就当没有，不影响加载，但通过 `onWarn` 留痕）。 */
export function statusBarApiOf(
  ctx: ClientCtx,
  onWarn?: (message: string, data?: Record<string, unknown>) => void,
): InputStatusBarApi | undefined {
  try {
    const api = ctx.get?.('inputStatusBar') as InputStatusBarApi | undefined;
    return api && typeof api.register === 'function' ? api : undefined;
  } catch (error) {
    onWarn?.('读取 inputStatusBar 服务异常，降级为兜底芯片', { error: error instanceof Error ? error.message : String(error) });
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
  onWarn?: (message: string, data?: Record<string, unknown>) => void;
}): WatchWiring {
  let disposeFallback: (() => void) | undefined;
  let disposeSegment: (() => void) | undefined;
  let api: InputStatusBarApi | undefined;
  let last: WatchSummary | null = null;
  let broken = '';
  let disposed = false;
  /** 这次会话里**见过**修复（读到过非空摘要）。读失败只在见过之后才算故障——见 `segmentOf`。 */
  let seenFix = false;

  const paint = (): void => {
    if (disposed) return;
    const item = segmentOf(last, broken, seenFix);
    // 没东西可显示就撤下（修复做完/清单被清空时那一段要跟着消失，容器在没有段时整条不渲染）。
    if (!item) {
      disposeSegment?.();
      disposeSegment = undefined;
      return;
    }
    if (!api) return;
    try {
      if (disposeSegment) api.update(item.id, item);
      else disposeSegment = api.register({ ...item, menu: () => <FixWatchMenu call={input.call as never} /> });
    } catch (error) {
      input.onWarn?.('状态条容器渲染段失败', { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const sync = async (): Promise<void> => {
    // 仅在容器模式（`api` 已接入）下由 wireWatch 轮询；兜底模式由 `FixWatchItem` 自己轮询，避免双倍空转 RPC。
    if (disposed || !api) return;
    try {
      const summary = (await input.call('pro-tester/watch')) as WatchSummary | null;
      if (disposed) return;
      last = summary;
      if (last) seenFix = true;
      broken = '';
    } catch (failure) {
      if (disposed) return;
      broken = failure instanceof Error ? failure.message : String(failure);
    }
    paint();
  };

  const attachToContainer = (container: InputStatusBarApi): void => {
    if (disposed) return;
    if (api && api !== container) {
      disposeSegment?.();
      disposeSegment = undefined;
    }
    // 容器来了：先撤掉自己的兜底芯片（否则同一个位置上会有两份东西），再同步并画段。
    disposeFallback?.();
    disposeFallback = undefined;
    api = container;
    paint();
    void sync();
  };

  // ① 读一次容器服务（复用结果避免重复触发读异常）。
  const existing = statusBarApiOf(input.ctx, input.onWarn);
  if (existing) {
    attachToContainer(existing);
  } else {
    disposeFallback = input.registerFallback();
    input.ctx.inject?.(['inputStatusBar'], (scope) => {
      if (disposed) return;
      attachToContainer(scope.inputStatusBar);
      const attached = scope.inputStatusBar;
      scope.effect(() => () => {
        if (api !== attached) return;
        disposeSegment?.();
        disposeSegment = undefined;
        api = undefined;
      });
    });
  }

  // ③ 轮询：只在容器模式活跃时拉取摘要，卸载时自动清表（首帧已由 attachToContainer 触发，不重复拉）。
  input.ctx.effect?.(() => {
    const timer = setInterval(() => void sync(), WATCH_POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
      disposeFallback?.();
      disposeFallback = undefined;
      disposeSegment?.();
      disposeSegment = undefined;
      api = undefined;
    };
  });

  return { attachToContainer };
}
