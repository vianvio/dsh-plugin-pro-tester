/**
 * 方案（`RunPlan`）的领域规则：**每一条都是可执行的测试用例代码**，不是一句描述。
 *
 * 这里放的是"什么算一条方案"的判据（能被跑、能落到哪、跑过没有）。执行本身在 `dispatch/run-plan.ts`
 * （落盘 + 真跑 + 归档证据），面板只读这里的结论。
 */
import type { PlanItem, Run, RunPlan } from './types.js';

/** 方案的两类（单测 / 端到端）。 */
export type PlanKind = 'unit' | 'e2e';

/** 老 run 里的字符串方案 / 半截对象 → 结构化的 `PlanItem`（缺 `code` 就是"还只是描述"）。 */
export function normalizePlanItem(raw: unknown, fallbackId: string): PlanItem {
  if (typeof raw === 'string') return { id: `plan_${fallbackId}`, title: raw.trim() || '(没有标题)', code: '' };
  const item = (raw ?? {}) as Partial<PlanItem>;
  return {
    id: typeof item.id === 'string' && item.id ? item.id : `plan_${fallbackId}`,
    title: typeof item.title === 'string' ? item.title : '(没有标题)',
    code: typeof item.code === 'string' ? item.code : '',
    ...(typeof item.target === 'string' && item.target ? { target: item.target } : {}),
    ...(typeof item.command === 'string' && item.command ? { command: item.command } : {}),
    ...(item.run ? { run: item.run } : {}),
  };
}

/** 这条能不能一键跑：有代码才算（空代码 = 还只是描述，面板要如实标出来）。 */
export function isRunnable(item: PlanItem): boolean {
  return typeof item?.code === 'string' && item.code.trim().length > 0;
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

/**
 * 按 id 取一条方案——**返回 run 里那个活对象**（不是副本）。
 *
 * 为什么强调这点：跑完方案要把 `item.run` 写回去（面板据此显示通过/失败）。`allPlanItems` 为了
 * 形状安全会规整出**新对象**，拿它写回等于写进空气（真事故：这一版的单测当场红了，`item.run` 一直是
 * undefined）。所以这里直接找 run 里那一份。
 */
export function planItemOf(run: Run, id: string): PlanItem | undefined {
  for (const bucket of [run.plan?.unit ?? [], run.plan?.e2e ?? []]) {
    for (const raw of bucket) {
      if (typeof raw !== 'string' && raw.id === id) return raw;
    }
  }
  return undefined;
}

export interface PlanStats {
  unit: number;
  e2e: number;
  /** 有代码、能一键跑的条数。 */
  runnable: number;
  /** 跑过且有结论（最近一次真跑）的条数。 */
  ran: number;
  /** 最近一次跑**失败**的条数：这些是"方案有问题"，要么改代码要么改实现。 */
  failing: number;
}

export function planStats(run: Run): PlanStats {
  const items = allPlanItems(run).map((entry) => entry.item);
  return {
    unit: run.plan?.unit?.length ?? 0,
    e2e: run.plan?.e2e?.length ?? 0,
    runnable: items.filter(isRunnable).length,
    ran: items.filter((item) => item.run).length,
    failing: items.filter((item) => item.run && item.run.exitCode !== 0).length,
  };
}

/** 追加一批方案；返回新加进来的那些（id 由调用方给，便于回执里指名道姓）。 */
export function appendPlan(plan: RunPlan, kind: PlanKind, items: PlanItem[]): PlanItem[] {
  plan[kind].push(...items);
  return items;
}
