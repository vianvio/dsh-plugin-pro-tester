/**
 * `tester_strategies`：**先定方向，再派探针**。
 *
 * 每个方向 = 一份方法论（skill）+ 一组事实工具（tools）。宿主会在分派前把事实采集好、归档成证据，
 * 再交给该方向的探针——所以不同方向的探针看到的是不同的资料、被问的是不同的问题。
 * 静态分析（依赖、行数、重复……）只是其中一部分事实；剩下的判断由探针按证据纪律给出。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { strategyList } from '../analysis/registry.js';
import { text, type ToolDeps } from './shared.js';

export function strategiesTool(_deps: ToolDeps) {
  return defineTool({
    name: 'tester_strategies',
    description:
      '列出**分析方向**（每个方向的方法论与客观事实工具）。方向是这次测试的**覆盖范围**：`tester_dispatch` 默认把全部方向放出去；这个工具用来看每个方向会拿到什么事实、以及必要时解释为什么收窄。收窄后报告会把未执行的方向标成"未执行"。',
    parameters: {},
    output: text,
    isConcurrencySafe: () => true,
    async execute() {
      return JSON.stringify(
        {
          strategies: strategyList().map((strategy) => ({
            id: strategy.id,
            label: strategy.label,
            whenToUse: strategy.whenToUse,
            kinds: strategy.kinds,
            facts: strategy.facts,
          })),
          howto: 'tester_dispatch（不带参数）= 全部方向并行；只在要收窄时才传 strategies: ["architecture", "duplication"]。',
        },
        null,
        2,
      );
    },
  });
}
