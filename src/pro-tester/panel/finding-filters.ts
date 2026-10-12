/**
 * 「发现」页那几行筛选标签：**点一下，清单只剩这一批**。
 *
 * 四根轴，各管一件事：
 *
 * * **状态**——这条现在到哪一步了：清单上是「待检查 / 已修复 / 仍未修复 / 说不清 / 场景已变」。**被移除的
 *   也在这根轴上**（它就是「已移除」那一个取值）：从前"看被移除的"是顶部一颗独立的切换按钮（点开一支
 *   单独的清单，再点「回到清单」切回来），于是面板上同时住着两套说法——"点标签筛"和"点按钮换清单"。
 *   真反馈："直接做成筛选标签即可，都可以通过筛选过滤实现"——现在合成一套：点「已移除」看它们、点
 *   「清单」回来（那一支里每张卡照样能逐条「恢复」）。
 * * **证据**——这条有多硬：已验证 / 仅静态 / 有用例 / 抓住（一条可以同时占几个：有可执行用例、跑挂了就是抓住）。
 * * **类别**——什么种类的问题，与卡片上那个 chip 逐字相同（`kindLabel`）。
 * * **方向**——哪个探针找出来的（与报告的方向汇总同一份判据）。
 *
 * 计数是**分面**的：算某一行的每个取值有几个时，把它自己那根轴放掉、其余三根轴上照筛——这样选中项
 * 永远不会显示成 0，别的行的数也如实跟着收窄。数字全部来自已经算好的清单状态与 `domain` 的判据
 * （`checkItemOf` / `isRunnable` / `kindLabel`），这里不另判一套。
 *
 * 判据是纯函数：不认识 React，所以能被单测直接钉住。
 */
import { caseOutcomeOf, isRunnable } from '../domain/case.js';
import { evidenceLevelLabel } from '../domain/evidence.js';
import { checkStatusLabel, type CheckItem } from '../domain/checklist.js';
import { kindLabel } from '../domain/finding.js';
import { CHECK_STATUSES, FINDING_KINDS, type CheckStatus, type FindingKind } from '../domain/types.js';
import { STRATEGY_META_LIST } from '../domain/strategy.js';
import { CUSTOM_DIRECTION, HOST_DIRECTION, directionOf } from '../domain/run.js';
import type { FilterEntry } from './filter-row.js';

/**
 * 一行筛选的材料：发现本身 + 它现在的清单状态 + 它属于哪个方向。
 *
 * 三者都**由调用点从 domain 取好**（`checkItemOf` / `run.checklist.dismissed` / `directionOf`），
 * 这里只做"该不该画出来"的判断。
 */
export interface FilterItem extends CheckItem {
  /** 在不在清单上（`run.checklist.dismissed`）。 */
  dismissed: boolean;
  /** 哪个探针找出来的（`directionOf` 的结果，与卡片上那个标签同一份判据）。 */
  direction: string;
}

/** 状态轴上的取值：`checklist` = 还在清单上（默认那一支），`dismissed` = 被移除的那一支。 */
export type StateValue = CheckStatus | 'open' | 'checklist' | 'dismissed';

/** 证据轴上的取值。**可以同时占几个**：有可执行用例、且跑挂了 = 有用例 + 抓住。 */
export type EvidenceValue = 'verified' | 'static' | 'case' | 'caught';

/** 四根轴现在选中的值（`null` = 这一根轴不筛；状态轴的"不筛"就是「清单」）。 */
export interface FilterPicks {
  state: StateValue;
  evidence: EvidenceValue | null;
  kind: FindingKind | null;
  direction: string | null;
}

/**
 * 状态轴上的取值顺序：清单（默认）在前，复核状态按「最该先看」排，被移除的收尾。
 *
 * `'open'`（待检查）排头，其余**按 `CHECK_STATUSES` 的顺序**排——新增一个复核状态时，标签行与契约同时认出它，不会出现"契约里有了、筛选里没有"。
 */
const STATE_ORDER: StateValue[] = ['open', ...CHECK_STATUSES];

const EVIDENCE_LABEL: Record<EvidenceValue, string> = { verified: evidenceLevelLabel('verified'), static: evidenceLevelLabel('static'), case: '有用例', caught: '抓住' };
const EVIDENCE_ORDER: EvidenceValue[] = ['verified', 'static', 'case', 'caught'];

/** 方向轴上"非探针"的两个来源（与 `directionOf` 同一套词）：排在探针之后。 */
const DIRECTION_ORDER = [...STRATEGY_META_LIST.map((strategy) => strategy.label), HOST_DIRECTION, CUSTOM_DIRECTION];

function stateLabel(value: StateValue): string {
  if (value === 'checklist') return '清单';
  if (value === 'dismissed') return '已移除';
  return checkStatusLabel(value);
}

/** 这条在不在状态轴上的这个取值里。「清单」= 还没被移除的那些，「已移除」= 被移除的那一批。 */
function inState(item: FilterItem, value: StateValue): boolean {
  if (value === 'checklist') return !item.dismissed;
  if (value === 'dismissed') return item.dismissed;
  return !item.dismissed && item.status === value;
}

/**
 * 这条在证据轴上占哪几个取值。
 *
 * 「有用例 / 抓住」的判据与报告那行用例统计**同一份**（`domain/case.ts`）：没有可执行代码的不算
 * "有用例"；"抓住"只看判词 `caught`——**超时与"没跑起来"都不算**（它们一个结论都没有；
 * 从前"exit ≠ 0 就算抓住"正好把这三种混成同一批最硬的证据）。
 */
function evidenceOf(item: FilterItem): EvidenceValue[] {
  const test = item.finding.case;
  const values: EvidenceValue[] = [item.finding.evidenceLevel === 'verified' ? 'verified' : 'static'];
  if (!isRunnable(test)) return values;
  values.push('case');
  if (caseOutcomeOf(test?.run) === 'caught') values.push('caught');
  return values;
}

/**
 * 这条材料过没过当前的筛选。
 *
 * `skip` = 算某一行的计数时**把自己那根轴放掉**：不然"点开某一行看它自己还有几条"永远是 0。
 */
export function matches(item: FilterItem, picks: FilterPicks, skip?: keyof FilterPicks): boolean {
  if (skip !== 'state' && !inState(item, picks.state)) return false;
  if (skip !== 'evidence' && picks.evidence && !evidenceOf(item).includes(picks.evidence)) return false;
  if (skip !== 'kind' && picks.kind && item.finding.kind !== picks.kind) return false;
  if (skip !== 'direction' && picks.direction && item.direction !== picks.direction) return false;
  return true;
}

/** 这次画出来的是哪一批（四根轴都筛完之后）。 */
export function visible(items: FilterItem[], picks: FilterPicks): FilterItem[] {
  return items.filter((item) => matches(item, picks));
}

/** 某一根轴放掉之后还剩几条——那一行「全部」上的数（"这一根轴不筛的话会看到多少条"）。 */
export function poolSize(items: FilterItem[], picks: FilterPicks, axis: keyof FilterPicks): number {
  return items.filter((item) => matches(item, picks, axis)).length;
}

/** 状态那一行：「清单 N」+ 有条目的复核状态 + 「已移除 N」（一支都没有时不画）。 */
export function stateEntries(items: FilterItem[], picks: FilterPicks): FilterEntry<StateValue>[] {
  const pool = items.filter((item) => matches(item, picks, 'state'));
  const count = (value: StateValue) => pool.filter((item) => inState(item, value)).length;
  return [
    { value: 'checklist', label: stateLabel('checklist'), count: count('checklist') },
    ...STATE_ORDER.map((value) => ({ value, label: stateLabel(value), count: count(value) })).filter((entry) => entry.count > 0),
    ...(count('dismissed') > 0 ? [{ value: 'dismissed' as const, label: stateLabel('dismissed'), count: count('dismissed') }] : []),
  ];
}

/** 证据那一行：四个取值**都画**——0 也是信息（"一条都跑不了"正是最该看见的那句）。 */
export function evidenceEntries(items: FilterItem[], picks: FilterPicks): FilterEntry<EvidenceValue>[] {
  const pool = items.filter((item) => matches(item, picks, 'evidence'));
  return EVIDENCE_ORDER.map((value) => ({ value, label: EVIDENCE_LABEL[value], count: pool.filter((item) => evidenceOf(item).includes(value)).length }));
}

/** 类别那一行：有条目的类别才画（取值词与卡片上的 chip 同一套）。 */
export function kindEntries(items: FilterItem[], picks: FilterPicks): FilterEntry<FindingKind>[] {
  const pool = items.filter((item) => matches(item, picks, 'kind'));
  return FINDING_KINDS.map((kind) => ({ value: kind, label: kindLabel(kind), count: pool.filter((item) => item.finding.kind === kind).length })).filter((entry) => entry.count > 0);
}

/** 方向那一行：哪个探针找出来的（顺序按方向表，非探针的两个来源收尾）。 */
export function directionEntries(items: FilterItem[], picks: FilterPicks): FilterEntry[] {
  const pool = items.filter((item) => matches(item, picks, 'direction'));
  const buckets = new Map<string, number>();
  for (const item of pool) buckets.set(item.direction, (buckets.get(item.direction) ?? 0) + 1);
  const rank = (value: string) => {
    const at = DIRECTION_ORDER.indexOf(value);
    return at === -1 ? DIRECTION_ORDER.length : at;
  };
  return [...buckets.entries()].sort((left, right) => rank(left[0]) - rank(right[0])).map(([value, count]) => ({ value, label: value, count }));
}

/** 现在筛的是哪几个值（清单顶上那行「筛选中：…」用的就是它；一个都没筛 = 空数组）。 */
export function activeLabels(picks: FilterPicks): string[] {
  const labels: string[] = [];
  if (picks.state !== 'checklist') labels.push(stateLabel(picks.state));
  if (picks.evidence) labels.push(EVIDENCE_LABEL[picks.evidence]);
  if (picks.kind) labels.push(kindLabel(picks.kind));
  if (picks.direction) labels.push(picks.direction);
  return labels;
}
