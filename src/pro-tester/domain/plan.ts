/**
 * 方案（`RunPlan`）的领域规则：**每一条都是可执行的测试用例代码**，不是一句描述。
 *
 * 用例本身的规则（什么算能跑）在 `domain/case.ts`——发现与方案共用那一份。
 * 这里只放"方案"自己的东西：单测/端到端两类、以及这一页的统计。
 *
 * **方案不能跑**：执行入口只有一个，就是「发现」页签上每条发现的「跑用例」（`dispatch/run-case.ts`）。
 * 从前方案条目也挂过 `run`（一键跑整份方案那条通道已删），于是报告里会长出"跑过 N 条 / 尚未执行"
 * 这种永远不会变的话术——现在契约里根本没有这个字段（`PlanItem` 不带 `run`），谁想加回执行能力，
 * 就得先加回一个真的生产者。
 */
import { isRunnable, normalizeCase } from './case.js';
import type { PlanItem, Run, RunPlan } from './types.js';

/** 方案的两类（单测 / 端到端）。 */
export type PlanKind = 'unit' | 'e2e';

/**
 * 老 run 里的字符串方案 / 半截对象 → 结构化的 `PlanItem`（缺 `code` 就是"还只是描述"）。
 *
 * 老数据上可能挂着 `run`（那个已删的运行入口留下的）：这里**明确丢掉**——没有生产者还留着它，
 * 报告与面板就会显示一个永远不会更新的"上次执行"。它当时跑出来的输出照旧在 `run.evidence` 里。
 */
export function normalizePlanItem(raw: unknown, fallbackId: string): PlanItem {
  if (typeof raw === 'string') return { id: `plan_${fallbackId}`, title: raw.trim() || '(没有标题)', code: '' };
  const item = (raw ?? {}) as Partial<PlanItem>;
  const fallback: PlanItem = { id: typeof item.id === 'string' && item.id ? item.id : `plan_${fallbackId}`, title: typeof item.title === 'string' ? item.title : '(没有标题)', code: '' };
  const normalized = normalizeCase(item) ?? { code: '' };
  return { ...fallback, code: normalized.code, ...(normalized.target ? { target: normalized.target } : {}), ...(normalized.command ? { command: normalized.command } : {}) };
}

/**
 * 全部方案（单测 + 端到端），带上是哪一类。
 *
 * 这里**再规整一次**：读盘那条路会走 `normalizeRun`，但面板/截图/测试也会直接拿内存里的 run
 * （老数据里方案还是字符串）——「面板不崩」是硬要求，所以判据自己保证形状，不指望调用方先规整过。
 */
export function allPlanItems(run: Run): { kind: PlanKind; item: PlanItem }[] {
  return [
    ...(run.plan?.unit ?? []).map((item, index) => ({ kind: 'unit' as const, item: normalizePlanItem(item, `unit_${index}`) })),
    ...(run.plan?.e2e ?? []).map((item, index) => ({ kind: 'e2e' as const, item: normalizePlanItem(item, `e2e_${index}`) })),
  ];
}

export interface PlanStats {
  unit: number;
  e2e: number;
  /** 带可执行代码的条数（没代码的只是描述，跑不了也就没法验收）。 */
  runnable: number;
}

export function planStats(run: Run): PlanStats {
  const items = allPlanItems(run).map((entry) => entry.item);
  return {
    unit: run.plan?.unit?.length ?? 0,
    e2e: run.plan?.e2e?.length ?? 0,
    runnable: items.filter(isRunnable).length,
  };
}

/** 追加一批方案；返回新加进来的那些（id 由调用方给，便于回执里指名道姓）。 */
export function appendPlan(plan: RunPlan, kind: PlanKind, items: PlanItem[]): PlanItem[] {
  plan[kind].push(...items);
  return items;
}
