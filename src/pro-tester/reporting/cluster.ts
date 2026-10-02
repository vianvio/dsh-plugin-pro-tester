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
import { SEVERITIES, type Finding, type Run, type Severity } from '../domain/types.js';
import { STRATEGY_IDS } from '../domain/strategy.js';
import { STRATEGY_SKILLS } from '../method/strategies.js';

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

/** 一条发现属于哪个方向：探针带策略就用策略名，否则按来源归类。 */
export function directionOf(run: Run, source: string): string {
  const task = run.tasks.find((candidate) => candidate.id === source);
  return task?.strategyLabel ?? (source === 'host' ? '宿主' : '自定义探针');
}

export function clusterFindings(run: Run): Cluster[] {
  const clusters = new Map<string, Cluster>();
  for (const finding of run.findings) {
    const key = (finding.where ?? finding.area ?? '未分类').replace(/:\d+(?:-\d+)?$/, '');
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
  tasks: number;
  findings: number;
  verified: number;
  blockers: number;
  /** 这个方向采集到的客观事实条数（宿主工具产出）。 */
  facts: number;
  /** 这次跑没跑这个方向。没跑的方向也会出现在汇总里（标成未覆盖）。 */
  covered: boolean;
}

export function strategySummary(run: Run): StrategySummary[] {
  const anyStrategy = run.tasks.some((task) => task.strategy);
  const summaries = new Map<string, StrategySummary>();
  const blank = (strategy: string, label: string): StrategySummary => ({ strategy, label, tasks: 0, findings: 0, verified: 0, blockers: 0, facts: 0, covered: false });

  // 有方向跑过：先把全部方向摆上桌（含没跑的）——结论的覆盖面一眼可查。
  if (anyStrategy) for (const id of STRATEGY_IDS) summaries.set(id, blank(id, STRATEGY_SKILLS[id].label));

  const entryFor = (id: string, label: string): StrategySummary => {
    const existing = summaries.get(id) ?? blank(id, label);
    summaries.set(id, existing);
    return existing;
  };
  for (const task of run.tasks) {
    const entry = entryFor(task.strategy ?? '(custom)', task.strategyLabel ?? '自定义探针');
    entry.tasks += 1;
    entry.covered = true;
    entry.facts += run.evidence.filter((item) => item.source === `facts:${task.strategy}`).length;
  }
  for (const finding of run.findings) {
    const task = run.tasks.find((candidate) => candidate.id === finding.source);
    const entry = entryFor(task?.strategy ?? '(custom)', task?.strategyLabel ?? '宿主/自定义');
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
