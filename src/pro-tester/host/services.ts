/**
 * 读一个**可选**服务的唯一写法：`ctx.get(name)`。
 *
 * 为什么不用 `ctx.subagents` / `ctx.skills`：属性读取对没声明 inject 的服务会抛，而这两条路
 * 各有各的杀伤力——读 `subagents` 抛在工具里（每次分派都炸），读 `skills` 抛在装配里
 * （后面的工具注册与面板通道全都不会执行，症状是"插件装了但什么都没有"）。
 * `get` 与 inject 无关，读不到就是 `undefined`。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { SubagentSeam } from '../dispatch/seam.js';

export function readService<T>(ctx: Context, name: string): T | undefined {
  try {
    return ((ctx as unknown as { get?: (name: string) => unknown }).get?.(name) as T | undefined) ?? undefined;
  } catch {
    return undefined;
  }
}

/** 子代理服务存在且长得对（有 start 与 list）才用它；否则当作"这台宿主不能并行"。 */
export function subagentsOf(ctx: Context): SubagentSeam | undefined {
  const service = readService<SubagentSeam>(ctx, 'subagents');
  return service && typeof service.start === 'function' && typeof service.list === 'function' ? service : undefined;
}
