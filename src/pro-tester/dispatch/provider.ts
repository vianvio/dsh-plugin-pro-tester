/**
 * 选哪个提供方、这台宿主能不能并行。
 *
 * 判据只有一份：`pickProvider`。面板上的"并行可用/不可用"、`tester_dispatch` 的实际行为、
 * 启动日志，读的都是它——不会出现"面板说能并行、工具说不能"。
 */
import type { SubagentSeam } from './seam.js';

/** 并发默认 4，上限 8：再多没有意义（每个子代理自己也在跑命令），而且会把宿主的调度压垮。 */
export const MAX_CONCURRENCY = 8;
export const DEFAULT_CONCURRENCY = 4;

export interface Parallelism {
  available: boolean;
  providers: string[];
  reason?: string;
}

export function pickProvider(seam: SubagentSeam, requested?: string): { provider?: string; unavailable?: string } {
  const names = seam.list();
  if (requested) {
    return names.includes(requested) || seam.hasProvider?.(requested) === true
      ? { provider: requested }
      : { unavailable: `这台宿主上没有名为 \`${requested}\` 的子代理提供方（有：${names.join(', ') || '无'}）。` };
  }
  // 默认 `spawn`：探针要的是**干净的上下文**——把整段对话继承给它，只会让它带着父会话的结论去"验证"。
  for (const candidate of ['spawn', 'fork']) if (names.includes(candidate)) return { provider: candidate };
  return { unavailable: `这台宿主没有注册任何子代理提供方（有：${names.join(', ') || '无'}），无法并行分派。` };
}

/** 面板/状态里的"这台宿主能不能并行"——与 dispatch 的判据同一份。 */
export function parallelism(subagents: SubagentSeam | undefined): Parallelism {
  if (!subagents) return { available: false, providers: [], reason: '宿主没有 subagents 服务' };
  const providers = subagents.list();
  const picked = pickProvider(subagents);
  return picked.provider ? { available: true, providers } : { available: false, providers, reason: picked.unavailable ?? '没有可用的子代理提供方' };
}
