/**
 * 读一个**可选**服务的唯一写法：`ctx.get(name)`（属性读取对没声明 inject 的服务会抛）。
 *
 * 这里也是**子代理三个平台版本的唯一归一化点**：
 * * 0.2.0：`list()` + `start(name, request)` → `{id, result, dispose}`；
 * * 0.2.1：`list()` + `startActivation({provider, label, request, signal, delivery})` → `{childId, result, dispose}`；
 * * 0.2.2（含 0.2.2-rc.5）：删除 `list()` 改 `getProvider(name)`，且 `startActivation` 把 `request` 拍平到顶层。
 *
 * 不归一化的后果是**静默降级**：新版本宿主被误判成"没有 subagents 服务"，一个探针都派不出去。
 * 常驻/续话那条腿留在 `host/resident.ts`；这里只把**一次性分派**与提供方发现归一化。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { SubagentChild, SubagentSeam, SubagentStartRequest } from '../dispatch/seam.js';
import { currentModelOptions, withCurrentModel, type ModelSelectionProjection } from './model-selection.js';

export function readService<T>(ctx: Context, name: string): T | undefined {
  try { return ((ctx as unknown as { get?: (name: string) => unknown }).get?.(name) as T | undefined) ?? undefined; }
  catch { return undefined; }
}

interface Activation { childId?: unknown; result?: Promise<unknown> | unknown; dispose?: () => Promise<void>; }

/** 平台原对象：三个版本的方法都按可选声明，`subagentsOf` 负责挑。 */
interface PlatformSubagents {
  list?: () => string[];
  getProvider?: (name: string) => unknown;
  providers?: Map<unknown, unknown>;
  drainDescendants?: unknown;
  start?: (name: string, request: SubagentStartRequest) => Promise<SubagentChild>;
  startActivation?: (spec: Record<string, unknown>) => Promise<Activation>;
}

const KNOWN_PROVIDERS = ['spawn', 'fork', 'acp'] as const;

/** 0.2.2+ 删除了 `list()`、提供 `getProvider()` / `drainDescendants()`，且把 `startActivation` 的 `request` 拍平到顶层。 */
export function isFlatActivationPlatform(platform: Record<string, unknown> | undefined): boolean {
  if (!platform) return false;
  return typeof platform.list !== 'function'
    && (typeof platform.getProvider === 'function' || typeof platform.drainDescendants === 'function');
}

/** 统一提供方枚举：0.2.0/0.2.1 直接调 `list()`；0.2.2+ 经 `getProvider()` 探测内置与已注册提供方。 */
function providerLister(platform: PlatformSubagents): (() => string[]) | undefined {
  if (typeof platform.list === 'function') return () => platform.list!.call(platform);
  if (typeof platform.getProvider !== 'function') return undefined;
  return () => {
    const found = new Set<string>();
    const has = (name: string): boolean => {
      try { return platform.getProvider!.call(platform, name) !== undefined; } catch { return false; }
    };
    for (const name of KNOWN_PROVIDERS) if (has(name)) found.add(name);
    if (platform.providers instanceof Map) {
      for (const key of platform.providers.keys()) if (typeof key === 'string' && has(key)) found.add(key);
    }
    return [...found];
  };
}

/** 把 0.2.1（嵌套 `request`）与 0.2.2+（拍平顶层）的 `startActivation` 归一成 `{id, result, dispose}`。 */
async function startViaActivation(
  platform: PlatformSubagents & { startActivation: NonNullable<PlatformSubagents['startActivation']> },
  provider: string,
  request: SubagentStartRequest,
): Promise<SubagentChild> {
  const body = {
    prompt: request.prompt,
    parent: request.parent,
    ...(request.outputSchema !== undefined ? { outputSchema: request.outputSchema } : {}),
    ...(request.agentOptions !== undefined ? { agentOptions: request.agentOptions } : {}),
  };
  const base = { provider, label: request.label ?? provider, signal: request.signal, delivery: 'caller' as const };
  const spec = isFlatActivationPlatform(platform as unknown as Record<string, unknown>)
    ? { ...base, ...body }
    : { ...base, request: body };
  const activation = await platform.startActivation.call(platform, spec);
  if (activation?.childId === undefined || typeof activation.dispose !== 'function' || activation.result === undefined) {
    throw new Error('subagents.startActivation 的返回值不符合契约（缺 childId / result / dispose）');
  }
  return {
    id: activation.childId as SubagentChild['id'],
    result: Promise.resolve(activation.result) as SubagentChild['result'],
    dispose: () => activation.dispose!.call(activation),
  };
}

/** 给子代理句柄挂上 `session/event` 观察口（0.2.0–0.2.2 共用），兼顾空闲卡死检测与 `turn/end` 真实错误捕获。 */
function withActivityWatch(ctx: Context, child: SubagentChild): SubagentChild {
  const on = (ctx as unknown as { on?: (event: string, listener: (session: { id?: unknown }, event?: unknown) => void) => unknown }).on;
  if (typeof on !== 'function') return child;
  const targetId = String(child.id);
  return {
    ...child,
    watchActivity: (onActivity, onError) => {
      const off = on.call(ctx, 'session/event', (session: { id?: unknown }, event?: unknown) => {
        if (String(session?.id ?? '') !== targetId) return;
        onActivity();
        const ev = event as { type?: unknown; data?: { reason?: { kind?: unknown; error?: { message?: unknown; code?: unknown } } } } | undefined;
        const err = ev?.type === 'turn/end' && ev.data?.reason?.kind === 'error' ? ev.data.reason.error : undefined;
        if (typeof err?.message === 'string' && err.message.trim()) {
          onError?.({ message: err.message.trim(), ...(typeof err.code === 'string' && err.code ? { code: err.code } : {}) });
        }
      });
      return () => { if (typeof off === 'function') off(); };
    },
  };
}

/** 子代理服务存在且可用（`list`/`getProvider` + `start`/`startActivation`）则归一成 `SubagentSeam`。 */
export function subagentsOf(ctx: Context): SubagentSeam | undefined {
  const platform = readService<PlatformSubagents>(ctx, 'subagents');
  const list = platform ? providerLister(platform) : undefined;
  if (!platform || !list) return undefined;
  const hasProvider = typeof platform.getProvider === 'function'
    ? (name: string) => platform.getProvider!.call(platform, name) !== undefined
    : undefined;
  const selection = {
    currentModelOptions: (parent: unknown) => currentModelOptions(
      parent,
      readService<ModelSelectionProjection>(ctx, 'sessionProjections'),
      readService<{ currentSelection(): unknown }>(ctx, 'agentDefaultModel'),
    ),
  };
  const shared = { list, ...(hasProvider ? { hasProvider } : {}), ...selection, platform };

  if (typeof platform.start === 'function') {
    return {
      ...shared,
      start: async (name, request) => withActivityWatch(ctx, await platform.start!.call(platform, name, withCurrentModel(selection, request))),
    };
  }
  if (typeof platform.startActivation === 'function') {
    const activate = platform as PlatformSubagents & { startActivation: NonNullable<PlatformSubagents['startActivation']> };
    return {
      ...shared,
      start: async (name, request) => withActivityWatch(ctx, await startViaActivation(activate, name, withCurrentModel(selection, request))),
    };
  }
  return undefined;
}
