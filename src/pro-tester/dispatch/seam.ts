/**
 * 子代理接缝：本插件只依赖子代理运行时的一小块。
 *
 * 刻意**不 import 它的类型**：这个插件在"没有 subagents 服务"的部署里也要能装上
 * （声明 inject 会把整个插件挡在加载门槛外）。读不到时降级成单机顺序执行并**明说**，
 * 而不是安静地假装并行。
 */
import type { Run, Task } from '../domain/types.js';

export interface SubagentSeam {
  list(): string[];
  start(name: string, request: {
    label?: string;
    prompt: unknown[];
    parent: unknown;
    signal: AbortSignal;
    outputSchema?: unknown;
    agentOptions?: unknown;
  }): Promise<{
    id: { toString(): string } | string;
    result: Promise<{ output?: unknown; structured?: unknown; diagnostic?: string; stopReason?: string }>;
    dispose(): Promise<void>;
  }>;
}

export interface DispatchTaskInput {
  label: string;
  area: string;
  prompt: string;
  /** 用哪个分析策略（`domain/strategy.ts` 的 id）。带策略的任务会先采集事实、再带 skill 出发。 */
  strategy?: string;
  /** 策略的显示名（报告与面板用；由调用方填，免得再查一次表）。 */
  strategyLabel?: string;
  /** 这是复核任务：结构化回传走 `dispatch/check.ts` 的契约，回收时写进待检查清单，不产生新发现。 */
  checkOf?: string;
}

export interface DispatchDeps {
  /**
   * 这次分派属于哪一次测试：**只读快照**（标题、范围、方向意图）。
   *
   * 别把它当成"我改的就是这一份"——`tester_status` 会把 store 里的 run 换成新对象
   * （`store.load(true)`），而探针自己就会调它。写 run 只有一条路：`mutate`，按 id 找。
   */
  run: Run;
  /** 提交记录展开出来的范围描述（`domain/run.ts` 的 `describeTargets`）。 */
  targets?: string;
  subagents: SubagentSeam | undefined;
  parent: unknown;
  signal: AbortSignal;
  /**
   * **写 run 的唯一出口**：宿主把它接到 `store.mutate` 上——改动落到 store **当前**那一份 run 上，
   * 改完立刻落盘。
   *
   * 为什么不是"拿着 run 对象自己改 + persist"：分派是后台跑的（分钟级），这段时间里别人会动同一份
   * run；攥着旧对象改的后果是探针跑完了也没人看得到（真事故见 `dispatch/worker.ts` 顶部）。
   */
  mutate: <T>(change: (run: Run) => T) => Promise<T>;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

export interface DispatchResult {
  started: { taskId: string; label: string; area: string; strategy?: string; checkOf?: string }[];
  /** 立刻返回时是空数组；`wait: true` 时是每个任务的结局。 */
  settled: { taskId: string; state: Task['state']; findingIds: string[]; summary?: string; error?: string }[];
  provider: string;
  concurrency: number;
  unavailable?: string;
  /** 按策略一键并行时，没有登记的方向（如实说，而不是静默丢掉）。 */
  unknownStrategies?: string[];
  /** 要复核但找不到的发现 id（同样如实说）。 */
  unknownChecks?: string[];
  /**
   * 这批任务**全部落定**（成功、失败都算）的句柄。`wait: false` 时，宿主就是靠它知道"该接下一批了"
   * ——「校验完成情况」的分批自动接续（`dispatch/verify.ts`）读的就是它。
   *
   * 没有任务、或第一批就派不出去时是 `undefined`。
   */
  background?: Promise<void>;
}
