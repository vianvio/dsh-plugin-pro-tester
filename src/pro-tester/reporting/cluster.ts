/**
 * 跨方向汇总：把多个探针、多个方向的发现**合到一起看**。
 *
 * 两件事：
 *
 * 1. **聚簇**——按文件把发现归到一起。同一处被几个方向同时点到（架构说分层、重复说两份实现、
 *    测试说零覆盖 = 同一个根因的不同侧面），往往就是主问题；排序规则是机械的、可复算的：
 *    最高严重度 → 是否被多个来源印证 → 已验证条数。
 * 2. **覆盖面**——方向是这次测试的覆盖范围，不是选项。只要有方向跑过，汇总就把**全部方向**摆上桌，
 *    没跑过的标成未覆盖：缺了哪一块必须看得见，而不是悄悄没有。
 */
import { parseWhereLocation } from '../domain/finding.js';
import { directionOf, isTaskActive, latestAttempts, taskSucceeded } from '../domain/run.js';
import { SEVERITIES, type Finding, type Run, type Severity } from '../domain/types.js';
import { STRATEGY_GROUPS, STRATEGY_GROUP_META, STRATEGY_IDS, STRATEGY_META, intendedStrategiesOf, strategyIdOf, type StrategyGroup } from '../domain/strategy.js';

export interface Cluster {
  /** 位置：文件级（去掉 `:行号`）；没有 where 就用 area。 */
  key: string;
  findings: Finding[];
  /** 报出这些发现的来源（探针 id 或 host）。 */
  sources: string[];
  /** 涉及的分析方向（策略显示名；自定义探针与宿主各算一类）。 */
  strategies: string[];
  severity: Severity;
  verified: number;
  /** 至少两个来源报到同一处 → 互相印证。 */
  corroborated: boolean;
}

export function clusterFindings(run: Run): Cluster[] {
  const clusters = new Map<string, Cluster>();
  for (const finding of run.findings) {
    const key = parseWhereLocation(finding.where)?.file ?? finding.area?.trim() ?? '未分类';
    const cluster = clusters.get(key) ?? { key, findings: [], sources: [], strategies: [], severity: finding.severity, verified: 0, corroborated: false };
    cluster.findings.push(finding);
    if (!cluster.sources.includes(finding.source)) cluster.sources.push(finding.source);
    const direction = directionOf(run, finding.source);
    if (!cluster.strategies.includes(direction)) cluster.strategies.push(direction);
    if (SEVERITIES.indexOf(finding.severity) < SEVERITIES.indexOf(cluster.severity)) cluster.severity = finding.severity;
    if (finding.evidenceLevel === 'verified') cluster.verified += 1;
    clusters.set(key, cluster);
  }
  return [...clusters.values()]
    .map((cluster) => ({ ...cluster, corroborated: cluster.sources.length > 1 }))
    .sort((left, right) => {
      const severity = SEVERITIES.indexOf(left.severity) - SEVERITIES.indexOf(right.severity);
      if (severity !== 0) return severity;
      const corroborated = Number(right.corroborated) - Number(left.corroborated);
      if (corroborated !== 0) return corroborated;
      return right.verified - left.verified;
    });
}

export interface StrategySummary {
  strategy: string;
  label: string;
  /**
   * 这不是一个分析方向（宿主自己记的发现、或没有方向的**自定义探针**）。
   *
   * 自定义探针各算一条（键是 `task:<id>`，与 `latestAttempts` 同一条规则）：从前它们被并进一个
   * `(custom)` 桶，两条一失败一成功的探针合成一条、`covered` 由最后一条决定——报告与 tester_status
   * 对同一份数据给出两个答案（真发现 f_b771aae1）。
   */
  custom: boolean;
  /** 派过几次（重跑过就是 2）——**现状由最后一次决定**，次数只是过程信息。 */
  tasks: number;
  findings: number;
  verified: number;
  blockers: number;
  /** 这个方向采集到的客观事实条数（宿主工具产出；每个方向只采一次，多个探针共用）。 */
  facts: number;
  /**
   * 这个方向**跑出结论了吗**：最新一次是 ok 或还在跑才算覆盖。
   *
   * 判据与面板「探针」那一栏**必须是同一个**（`latestAttempts` + 任务状态）：探针挂掉的方向，
   * 报告说"已跑、不用补"、面板说"没跑成、可以重跑"——同一件事两个答案，是最伤信任的那种不一致。
   */
  covered: boolean;
}

export function strategySummary(run: Run): StrategySummary[] {
  const anyStrategy = run.tasks.some((task) => task.strategy);
  const summaries = new Map<string, StrategySummary>();
  const blank = (strategy: string, label: string, custom = false): StrategySummary => ({ strategy, label, custom, tasks: 0, findings: 0, verified: 0, blockers: 0, facts: 0, covered: false });

  // 有方向跑过：按本次模式/意图的目标方向摆上桌（代码探测 11 项 / 套件治理 3 项 / 显式全选 14 项），
  // 既让缺口一眼可查，又不让治理 run 报 11 个代码方向"未执行"。
  const tableIds = intendedStrategiesOf(run);
  if (anyStrategy) for (const id of tableIds) summaries.set(id, blank(id, STRATEGY_META[id].label));

  const entryFor = (key: string, label: string, custom: boolean): StrategySummary => {
    const existing = summaries.get(key) ?? blank(key, label, custom);
    summaries.set(key, existing);
    return existing;
  };
  // 每个方向只看**最新一次**（`latestAttempts`）：报告与面板说的是同一件事。
  // 事实按方向采一次、多探针共用，所以这里也只数一次——按 task 累加会让 2 个探针的方向翻倍。
  for (const { task, attempts } of latestAttempts(run)) {
    // 有方向的按方向归一条；没有方向的**各算一条**（键带任务 id，与 `latestAttempts` 同一规则），
    // 否则两条自定义探针会被合成一条、由最后一条决定 covered。
    // 归一化到登记过的 id：历史 run 里的旧 id（`implementation`）读成今天的 `behavior`，不另立一条"未登记方向"。
    const key = strategyIdOf(task.strategy) ?? task.strategy ?? `task:${task.id}`;
    const label = task.strategy ? (summaries.get(key)?.label ?? task.strategyLabel ?? task.strategy) : directionOf(run, task.id);
    const entry = entryFor(key, label, !task.strategy);
    entry.tasks += attempts;
    entry.covered = taskSucceeded(task) || isTaskActive(task);
    entry.facts = task.strategy ? run.evidence.filter((item) => item.source === `facts:${key}`).length : 0;
  }
  for (const finding of run.findings) {
    const task = run.tasks.find((candidate) => candidate.id === finding.source);
    // 方向名统一走 `directionOf`（面板发现筛选、状态里下一步读的也是它）——不在这里再实现一遍取名。
    const key = task ? (strategyIdOf(task.strategy) ?? task.strategy ?? `task:${task.id}`) : 'host';
    const entry = entryFor(key, directionOf(run, finding.source), !task?.strategy);
    entry.findings += 1;
    if (finding.evidenceLevel === 'verified') entry.verified += 1;
    if (finding.severity === 'blocker') entry.blockers += 1;
  }

  const order = new Map<string, number>(STRATEGY_IDS.map((id, index) => [id, index]));
  return [...summaries.values()].sort((left, right) => {
    if (left.covered !== right.covered) return Number(right.covered) - Number(left.covered);
    const byFindings = right.findings - left.findings;
    if (byFindings !== 0) return byFindings;
    return (order.get(left.strategy) ?? 99) - (order.get(right.strategy) ?? 99);
  });
}

/** 一个组的覆盖现状：**覆盖面的单位是组，不是单个方向**（见 `domain/strategy.ts` 的 `STRATEGY_GROUPS`）。 */
export interface GroupCoverage {
  group: StrategyGroup;
  label: string;
  question: string;
  /** 这个组里有几个方向、跑出结论了几个。 */
  total: number;
  covered: number;
  /** 组里**一个都没跑**——这是"这一整类问题没人看"的信号，比单个方向没跑更该说出来。 */
  empty: boolean;
}

/**
 * 按组汇总覆盖：报告与面板共用这一份（"缺哪一类"必须只有一个答案）。
 *
 * 为什么要有它（真事故的形状）：孤儿宿主漏检之后复盘，9 个方向落在 4 条不同的轴上，而清单是平铺的
 * ——"行为"那条轴上当时只有 1 个方向，从清单上根本看不出它空着。按组一看就明白。
 */
export function groupCoverage(run: Run): GroupCoverage[] {
  const summaries = strategySummary(run);
  const byId = new Map(summaries.map((item) => [item.strategy, item]));
  const ran = summaries.some((item) => !item.custom);
  if (!ran) return [];
  const tableIds = new Set(intendedStrategiesOf(run));
  return STRATEGY_GROUPS.map((group) => {
    const ids = STRATEGY_IDS.filter((id) => STRATEGY_META[id].group === group && tableIds.has(id));
    const covered = ids.filter((id) => byId.get(id)?.covered).length;
    return {
      group,
      label: STRATEGY_GROUP_META[group].label,
      question: STRATEGY_GROUP_META[group].question,
      total: ids.length,
      covered,
      empty: ids.length > 0 && covered === 0,
    };
  }).filter((item) => item.total > 0);
}
