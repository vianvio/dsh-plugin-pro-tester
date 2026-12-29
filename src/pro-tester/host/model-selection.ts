/**
 * 面板启动分析不经过主对话的下一次 LLM 请求，不能只读 requestHeader（它仍可能是旧模型）。
 * 读 DSH 官方 modelSelection 投影的 pending，再回落实际请求 / 默认模型 / 创建配置。
 * 不改父会话，也不扫描会话事件；一次性与常驻子代理共用这一处路由覆盖。
 */
import type { SubagentModelOptions, SubagentStartRequest } from '../dispatch/seam.js';
import { configFlag } from '../persistence/config.js';

const HIGH_EFFORTS = new Set(['high', 'xhigh', 'max']);

function applyEffortCap(route: SubagentModelOptions | undefined): SubagentModelOptions | undefined {
  if (!route) return undefined;
  if (route.reasoningEffort && HIGH_EFFORTS.has(route.reasoningEffort) && configFlag('DSH_PRO_TESTER_CAP_PROBE_EFFORT', 'capProbeEffort')) {
    return { ...route, reasoningEffort: 'medium' };
  }
  return route;
}

export interface ModelSelectionProjection {
  /** DSH 0.3+/0.4+ 官方只读投影快照（0.4 起 `stateOf` 会触发弃用警告）。 */
  getProjections?(session: unknown, keys: string[]): {
    values?: { modelSelection?: { next?: unknown; lastUsed?: unknown } | null };
    error?: unknown;
  };
  /** 兼容旧宿主/测试替身的直接投影读取。 */
  stateOf?(session: unknown, key: 'modelSelection'): { pending?: unknown; lastUsed?: unknown } | undefined;
}

interface ParentRoute {
  options?: unknown;
  session?: { requestHeader?: () => { config?: unknown; adapterDefaults?: { reasoningEffort?: boolean } } | undefined };
}

/** 从平台数据里只取模型路由；不把其它请求配置、工具或凭据带进子代理 options。 */
function routeOf(value: unknown): SubagentModelOptions | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const route = value as Record<string, unknown>;
  if (typeof route.provider !== 'string' || !route.provider || typeof route.model !== 'string' || !route.model) return undefined;
  return {
    provider: route.provider,
    model: route.model,
    ...(typeof route.reasoningEffort === 'string' ? { reasoningEffort: route.reasoningEffort } : {}),
  };
}

function readModelProjection(
  projections: ModelSelectionProjection | undefined,
  session: unknown,
): { next?: unknown; lastUsed?: unknown } | undefined {
  if (!projections || !session) return undefined;
  try {
    if (typeof projections.getProjections === 'function') {
      const snapshot = projections.getProjections(session, ['modelSelection']);
      if (snapshot?.error) return undefined;
      const view = snapshot?.values?.modelSelection;
      return view ? { next: view.next, lastUsed: view.lastUsed } : undefined;
    }
    const state = projections.stateOf?.(session, 'modelSelection');
    return state ? { next: state.pending, lastUsed: state.lastUsed } : undefined;
  } catch {
    return undefined;
  }
}

export function currentModelOptions(
  parent: unknown,
  projections?: ModelSelectionProjection,
  defaults?: { currentSelection(): unknown },
): SubagentModelOptions | undefined {
  const agent = parent as ParentRoute | undefined;
  const session = agent?.session;
  const state = readModelProjection(projections, session);
  const next = routeOf(state?.next);
  if (next) return applyEffortCap(next);
  const header = session?.requestHeader?.();
  const used = routeOf(header?.config) ?? routeOf(state?.lastUsed);
  if (used) {
    // 与主对话 selectionFor 一致：适配器自动填的 effort 不当成用户选择。
    if (header?.adapterDefaults?.reasoningEffort) delete used.reasoningEffort;
    return applyEffortCap(used);
  }
  return applyEffortCap(routeOf(defaults?.currentSelection()) ?? routeOf(agent?.options));
}

export interface ModelSelectionSource {
  currentModelOptions?: (parent: unknown) => SubagentModelOptions | undefined;
}

export function withCurrentModel<T extends Pick<SubagentStartRequest, 'parent' | 'agentOptions'>>(
  source: ModelSelectionSource | undefined,
  request: T,
): T {
  const selected = source?.currentModelOptions?.(request.parent);
  if (!selected) return request;
  return {
    ...request,
    // 显式 undefined 清掉旧模型的 effort（同模型取消 effort 时 SDK 不会替我们清）。
    agentOptions: { ...(request.agentOptions as object | undefined), ...selected, reasoningEffort: selected.reasoningEffort },
  };
}
