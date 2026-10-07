/**
 * 分析策略：**先定"从哪个方向分析"，再决定给这个探针什么 skill 与什么事实工具**。
 *
 * 为什么要有这一层：一个通用的"帮我找问题"提示词会让每个探针都按同一种方式看代码，于是所有人
 * 都在读代码猜，没有人去数行数、画依赖、比对照表。策略把三件事绑在一起：
 *
 * 1. **skill**——这个方向问什么、什么算问题、严重度怎么判（一方向一份，不是一份通用方法论）；
 * 2. **facts**——宿主能在分派前机械采集的客观事实（行数、依赖边、重复映射、测试清单……），
 *    它们先归档成证据，再作为参考信息交到探针手上；
 * 3. **kinds**——这个方向通常产出哪几类发现。
 *
 * 事实负责"客观"，skill + 模型负责"主次"；多个方向的结果在报告里汇总（`reporting/cluster.ts`）。
 *
 * 注意：静态分析（比如依赖方向）只是**事实之一**——它给的是参考信息，不是架构结论。
 */
import type { FindingKind } from './types.js';

export const STRATEGY_IDS = ['architecture', 'pattern', 'duplication', 'test-gap', 'implementation', 'logging', 'performance'] as const;
export type StrategyId = (typeof STRATEGY_IDS)[number];

/** 一个方向的方法论文本（纯数据；事实提供方在 `analysis/registry.ts` 里绑定）。 */
export interface StrategyText {
  label: string;
  /** 什么时候该用它——写进 `tester_strategies` 的返回，让模型知道每个方向覆盖什么。 */
  whenToUse: string;
  /** 这个方向的方法论：问什么、事实怎么用、什么算问题、严重度怎么判。 */
  skill: string;
  /** 通常产出哪几类发现（提示用，不强制）。 */
  kinds: FindingKind[];
}

/** 绑定好事实提供方的策略（`analysis/registry.ts` 的产物）。 */
export interface Strategy extends StrategyText {
  id: StrategyId;
  /** 客观事实的来源：宿主在分派前跑这些工具，把结果归档成证据再交到探针手上。 */
  facts: { id: string; label: string }[];
}
