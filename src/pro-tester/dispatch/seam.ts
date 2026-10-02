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
  run: Run;
  /** 提交记录展开出来的范围描述（`git/targets.ts` 的 `describeTargets`）。 */
  targets?: string;
  subagents: SubagentSeam | undefined;
  parent: unknown;
  signal: AbortSignal;
  /** 每次 run 有变化时落盘（分派是后台的，面板要能实时看到）。 */
  persist: () => Promise<void>;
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
}
