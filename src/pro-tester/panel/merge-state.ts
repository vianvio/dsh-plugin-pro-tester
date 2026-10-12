/**
 * 面板与宿主之间那份状态的**两件事**：发什么（`stateRequestBody`）、收到怎么并（`mergePanelState`）。
 * 都是纯函数，没有 React，好单独钉住。
 *
 * 为什么需要它（真发现：轮询负载 63% 是面板从不渲染的探针提示词）：宿主从前每 1.5 秒回一份**全新**
 * 的 run 对象图，`setState(next)` 每次都换引用，于是 `view.tsx` 的 `useMemo(..., [run])` 永远不命中，
 * 整棵面板树每 1.5 秒重算一次。
 *
 * 现在宿主说"你手里那份没变"（`unchanged: true`，run 缺席）时，这里**保住上一份 run 的对象引用**；
 * 连几个轻量字段都一样就把 `prev` 本身还回去——`setState` 收到同一个引用会直接跳过重渲染。
 */
import type { PanelState } from './types.js';

/**
 * 一次状态轮询要发的东西。
 *
 * `rev` 是**上一次**宿主给的那个版本：一样的话宿主只回几个轻量字段（"没变，别重发整份"）。
 * 没有它（刚打开面板）就不带——宿主那边"不知道"等于"回整份"，判据不许猜。
 */
export function stateRequestBody(sessionId: string | undefined, rev: string | undefined): Record<string, unknown> {
  return { sessionId, rev };
}

/** 值比较（`host` / `main` 是几个字段的小对象；宿主每次调用都会新造一个，比引用没意义）。 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 除 `run` 之外的那几个字段是否一样（`run` 不参与：它的判据是宿主给的 `rev`）。
 *
 * `unchanged` 标记本身**不参与**比较：回的是"没变"，那就该保住上一份（连对象都别换），而不是因为
 * 上一份没有这个标记就多渲染一次。
 */
function sameLight(a: PanelState, b: PanelState): boolean {
  return a.rev === b.rev && sameValue(a.parallelism, b.parallelism) && sameValue(a.host, b.host) && sameValue(a.main, b.main);
}

export function mergePanelState(prev: PanelState | null, next: PanelState): PanelState {
  if (!next.unchanged) return next;
  // 没有底稿就"保不住"上一份：如实返回，`run` 缺席由读的地方当空处理。宿主只在客户端带了版本时
  // 才回 unchanged（见 `panel-rpc/read-handlers.ts`），所以这条只是兜底，不参与正常时序。
  if (!prev) return { ...next, run: next.run ?? null };
  const merged: PanelState = { ...next, run: prev.run ?? null };
  return sameLight(prev, merged) ? prev : merged;
}
