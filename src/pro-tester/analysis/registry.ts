/**
 * 策略注册表：**把"方向的方法论"与"这个方向能拿到的客观事实"绑在一起**。
 *
 * 这是那个设计思路的落点：不同的分析策略 = 不同的 skill + 不同的 tools 组合。
 * 想加一个新方向（性能、安全、可运维性）：写一份 `method/strategies.ts` 的方法论 +
 * 一个事实提供方（如果需要），在这里登记，`tester_strategies` 与 `tester_dispatch` 自动认它。
 */
import { STRATEGY_IDS, type Strategy, type StrategyId } from '../domain/strategy.js';
import { STRATEGY_SKILLS } from '../method/strategies.js';
import { depsFacts } from './facts/deps.js';
import { logFacts } from './facts/logs.js';
import { duplicateFacts } from './facts/duplicates.js';
import { patternFacts } from './facts/patterns.js';
import { perfFacts } from './facts/perf.js';
import { sizeFacts } from './facts/size.js';
import { structureFacts } from './facts/structure.js';
import { testFacts } from './facts/tests.js';
import type { FactProvider } from './types.js';

/** 事实提供方清单（id → 实现）。 */
export const FACT_PROVIDERS: Record<string, FactProvider> = {
  [sizeFacts.id]: sizeFacts,
  [depsFacts.id]: depsFacts,
  [duplicateFacts.id]: duplicateFacts,
  [patternFacts.id]: patternFacts,
  [testFacts.id]: testFacts,
  [logFacts.id]: logFacts,
  [structureFacts.id]: structureFacts,
  [perfFacts.id]: perfFacts,
};

/** 每个方向默认采集哪些事实。`implementation` 没有现成事实——它的事实要探针自己跑出来。 */
const FACTS_OF: Record<StrategyId, string[]> = {
  // 架构：规模 + 依赖方向 + 目录结构（真需求：分层分析里也要能说清结构合不合理）
  architecture: ['size', 'deps', 'structure'],
  // 职责与协作：形状事实（抽象/分派/可变状态/入度）+ 规模（上帝文件要先看得见它有多大）
  pattern: ['patterns', 'size'],
  duplication: ['duplicates'],
  'test-gap': ['tests'],
  implementation: [],
  // 可运维性：日志与排查链路的事实（调用点、静默 catch、固定文案、零日志的 IO 文件）
  logging: ['logs'],
  // 性能：形状线索（同步 IO / 循环里 await / 线性查找 / 无界增长…）+ 规模
  performance: ['perf', 'size'],
};

export const STRATEGIES: Record<StrategyId, Strategy> = Object.fromEntries(
  STRATEGY_IDS.map((id) => [
    id,
    {
      id,
      ...STRATEGY_SKILLS[id],
      facts: FACTS_OF[id].map((factId) => ({ id: factId, label: FACT_PROVIDERS[factId]?.label ?? factId })),
    },
  ]),
) as Record<StrategyId, Strategy>;

export const strategyList = (): Strategy[] => STRATEGY_IDS.map((id) => STRATEGIES[id]);

export function strategyById(id: string): Strategy | undefined {
  return (STRATEGY_IDS as readonly string[]).includes(id) ? STRATEGIES[id as StrategyId] : undefined;
}
