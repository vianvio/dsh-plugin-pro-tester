/**
 * 策略注册表：**把"方向的方法论"与"这个方向能拿到的客观事实"绑在一起**。
 *
 * 这是那个设计思路的落点：不同的分析策略 = 不同的 skill + 不同的 tools 组合。
 * 想加一个新方向（性能、安全、可运维性）：写一份 `method/strategies.ts` 的方法论 +
 * 一个事实提供方（如果需要），在这里登记，`tester_strategies` 与 `tester_dispatch` 自动认它。
 */
import { STRATEGY_IDS, STRATEGY_META, strategyIdOf, type Strategy, type StrategyId } from '../domain/strategy.js';
import { STRATEGY_SKILLS } from '../method/strategies.js';
import { depsFacts } from './facts/deps.js';
import { deletableFacts } from './facts/deletable.js';
import { logFacts } from './facts/logs.js';
import { duplicateFacts } from './facts/duplicates.js';
import { patternFacts } from './facts/patterns.js';
import { contractFacts } from './facts/contracts.js';
import { handleFacts } from './facts/handles.js';
import { perfFacts } from './facts/perf.js';
import { safetyFacts } from './facts/safety.js';
import { sizeFacts } from './facts/size.js';
import { structureFacts } from './facts/structure.js';
import { suiteFacts } from './facts/suite.js';
import { testFacts } from './facts/tests.js';
import type { FactProvider } from './types.js';

/** 事实提供方清单（id → 实现）。 */
export const FACT_PROVIDERS: Record<string, FactProvider> = {
  [sizeFacts.id]: sizeFacts,
  [depsFacts.id]: depsFacts,
  [duplicateFacts.id]: duplicateFacts,
  [patternFacts.id]: patternFacts,
  [testFacts.id]: testFacts,
  [suiteFacts.id]: suiteFacts,
  [logFacts.id]: logFacts,
  [structureFacts.id]: structureFacts,
  [perfFacts.id]: perfFacts,
  [handleFacts.id]: handleFacts,
  [safetyFacts.id]: safetyFacts,
  [contractFacts.id]: contractFacts,
  [deletableFacts.id]: deletableFacts,
};

/** 每个方向默认采集哪些事实。`behavior` 没有现成事实——它的事实要探针自己跑出来。 */
const FACTS_OF: Record<StrategyId, string[]> = {
  // 架构：规模 + 依赖方向 + 目录结构（真需求：分层分析里也要能说清结构合不合理）
  architecture: ['size', 'deps', 'structure'],
  // 职责与协作：形状事实（抽象/分派/可变状态/入度）+ 规模（上帝文件要先看得见它有多大）
  pattern: ['patterns', 'size'],
  duplication: ['duplicates'],
  'test-gap': ['tests'],
  behavior: [],
  // 可运维性：日志与排查链路的事实（调用点、静默 catch、固定文案、零日志的 IO 文件）
  logging: ['logs'],
  // 性能：形状线索（同步 IO / 循环里 await / 线性查找 / 无界增长…）+ 规模
  performance: ['perf', 'size'],
  // 可删减：入口/可达性、引用面、单实现抽象、残留痕迹——全在这一份事实里（不然每加一条线索就要改两处）
  deletable: ['deletable'],
  // 生命周期：常驻句柄与释放面（注册与注销成不成对；谁会决定宿主进程能不能退出）
  lifecycle: ['handles'],
  // 安全：五类形状线索（危险 API / 拼命令 / 秘密落点 / 危险默认值）——**结论要可控输入**，形状只是形状
  security: ['safety'],
  // 对外契约：包的对外面 + 公开导出面 + 协议定义点（版本范围与实装版本要对得上）
  contract: ['contracts'],
  // 测试套件治理三方向：基于 .pro-tester/cases/ 真实盘点、场景覆盖与规范卫生
  'suite-consolidate': ['suite'],
  'suite-coverage': ['suite', 'tests'],
  'suite-hygiene': ['suite'],
};

export const STRATEGIES: Record<StrategyId, Strategy> = Object.fromEntries(
  STRATEGY_IDS.map((id) => [
    id,
    {
      id,
      // 元数据（label / group / whenToUse）+ **面板也在读的同一份清单**；正文只在 method/ 里有一份。
      ...STRATEGY_META[id],
      ...STRATEGY_SKILLS[id],
      facts: FACTS_OF[id].map((factId) => ({ id: factId, label: FACT_PROVIDERS[factId]?.label ?? factId })),
    },
  ]),
) as Record<StrategyId, Strategy>;

export const strategyList = (): Strategy[] => STRATEGY_IDS.map((id) => STRATEGIES[id]);

export function strategyById(id: string): Strategy | undefined {
  // **认旧 id**（`implementation` → `behavior`）：历史 run 与老调用方不该因为一次改名变成"未登记方向"。
  const resolved = strategyIdOf(id);
  return resolved ? STRATEGIES[resolved] : undefined;
}
