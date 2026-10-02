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
import { duplicateFacts } from './facts/duplicates.js';
import { sizeFacts } from './facts/size.js';
import { testFacts } from './facts/tests.js';
import type { FactProvider } from './types.js';

/** 事实提供方清单（id → 实现）。 */
export const FACT_PROVIDERS: Record<string, FactProvider> = {
  [sizeFacts.id]: sizeFacts,
  [depsFacts.id]: depsFacts,
  [duplicateFacts.id]: duplicateFacts,
  [testFacts.id]: testFacts,
};

/** 每个方向默认采集哪些事实。`implementation` 没有现成事实——它的事实要探针自己跑出来。 */
const FACTS_OF: Record<StrategyId, string[]> = {
  architecture: ['size', 'deps'],
  duplication: ['duplicates'],
  'test-gap': ['tests'],
  implementation: [],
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
