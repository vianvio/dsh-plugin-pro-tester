/**
 * **一次测试的"停止"开关**：把在跑的子代理全部关掉（探测与校验共用同一条路）。
 *
 * 为什么需要它（用户提的需求）：探测与复核都是分钟级的后台活，派出去了就没有回头路——除了重启 DSH。
 * 驱动的 `subagents.start({ signal })` 本来就认**调用方的取消**（`signal.throwIfAborted()` /
 * 错误码 `CANCELLED`），所以这件事只需要三样东西：
 *
 * 1. **共享一个可中止的 signal**（按会话一份）：从前面板那条路每次派探针都 `new AbortController().signal`
 *    ——一个永远不中止的信号，于是"停"没有任何着力点；
 * 2. **登记活着的子代理句柄**：光取消信号够让驱动收手，但"**把所有 subagent 都关闭**"要显式 dispose；
 * 3. **停完换一个新 signal**：否则停过一次之后这个会话再也派不出探针（aborted 的 signal 永久有效）。
 *
 * 纪律：dispose 失败**如实收集**（返回值里带 errors），不吞；停完的任务状态由调用方（端点）落成
 * `aborted`，并写清是"用户点了停止"。
 */
import type { SubagentSeam } from '../dispatch/seam.js';

/** 一个会话的控制器与它名下活着的子代理。 */
interface SessionControl {
  controller: AbortController;
  children: Set<{ dispose(): Promise<void> }>;
}

const sessions = new Map<string, SessionControl>();

const controlOf = (sessionId: string | undefined): SessionControl => {
  const key = sessionId ?? '__no-session__';
  const known = sessions.get(key);
  if (known) return known;
  const fresh: SessionControl = { controller: new AbortController(), children: new Set() };
  sessions.set(key, fresh);
  return fresh;
};

/** 这个会话的取消信号（派探针/复核时用**这一份**，别再造新的）。 */
export function signalFor(sessionId: string | undefined): AbortSignal {
  return controlOf(sessionId).controller.signal;
}

/**
 * 登记一个活着的子代理；返回"注销"函数（任务收尾时调用）。
 *
 * 为什么不由宿主自己去 `subagents.list()` 找：那是"这台机器上有哪些提供方"，不是"这次跑着哪些子代理"。
 * 句柄只有 `start()` 的返回值里有，而那次调用发生在 dispatch 层——所以由它登记，宿主只负责关。
 */
export function trackChild(sessionId: string | undefined, child: { dispose(): Promise<void> }): () => void {
  const control = controlOf(sessionId);
  control.children.add(child);
  return () => void control.children.delete(child);
}

export interface StopReport {
  /** 试着关掉几个子代理。 */
  children: number;
  /** 关不掉的（如实报，不吞）。 */
  errors: string[];
}

/** 停：取消信号 + 显式 dispose 每一个活着的子代理 + 换一份新信号（这样停完还能再派）。 */
export async function stopSession(sessionId: string | undefined): Promise<StopReport> {
  const key = sessionId ?? '__no-session__';
  const control = controlOf(key);
  const children = [...control.children];
  control.controller.abort();
  const errors: string[] = [];
  await Promise.all(
    children.map(async (child) => {
      try {
        await child.dispose();
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }),
  );
  // 换一份新的：下一次分派要能正常跑（否则这个会话"停"一次就废了）。
  sessions.set(key, { controller: new AbortController(), children: new Set() });
  return { children: children.length, errors };
}

/** 现在还有几个活着的子代理（面板要显示"此刻在跑几个"时用；没登记过就是 0）。 */
export function liveChildren(sessionId: string | undefined): number {
  return controlOf(sessionId).children.size;
}

/** 列出全部已登记控制器的会话键（插件卸载时遍历清空并释放所有会话句柄）。 */
export function trackedSessionIds(): string[] {
  return [...sessions.keys()];
}

/** 接缝类型：dispatch 层只认这个形状（不 import 本文件）。 */
export type StopSeam = (sessionId: string | undefined) => Promise<StopReport>;

/** 宿主侧的子代理类型（仅为类型标注方便）。 */
export type LiveChild = Awaited<ReturnType<NonNullable<SubagentSeam>['start']>>;
