/**
 * **用例清单**（治理的整合对象）：一条用例的形状、规整、规范落点，以及"该不该留在项目目录里"。
 *
 * 口径（用户拍的）：**探测与治理用的是同一批用例**——探测负责"用"和"新增"，治理负责整合、去重、
 * 按维护性评估、必要时淘汰。清单只有一份（写在项目目录的 `.pro-tester/governance.json`），治理目录下
 * 只留清单里没被淘汰的用例文件（不在清单里的一律清掉）。
 *
 * 与 `domain/governance.ts` 的分工：那边是**场景与覆盖率**（覆盖度的口径），这边是**用例本身**。
 */
import type { GovernanceState } from './governance.js';

export type CaseStatus = 'new' | 'kept' | 'dropped';

export interface CaseItem {
  id: string;
  kind: 'e2e' | 'unit';
  /** **这条用例是干什么的**（单测卡片上要写清楚的那句话）。 */
  purpose: string;
  /** 覆盖哪条场景（e2e 应该都有；单测可以没有）。 */
  scenarioId?: string;
  /** 用例代码（**规范保留**：同时写到项目目录里，见 `persistence/governance-store.ts`）。 */
  code: string;
  /** 落点（相对仓库根；默认治理目录下的规范路径）。 */
  target?: string;
  /** 跑它的命令（默认 `node --test <target>`）。 */
  command?: string;
  status: CaseStatus;
  /** 淘汰理由（`dropped` 时写清为什么，别让下一个人重新加一遍）。 */
  note?: string;
  at: number;
}

/** 这份仓库的治理状态（一份文件一份，落在**项目目录**里：`.pro-tester/governance.json`）。 */

export const GOVERNANCE_DIR = '.pro-tester';
export const GOVERNANCE_FILE = `${GOVERNANCE_DIR}/governance.json`;
export const CASES_DIR = `${GOVERNANCE_DIR}/cases`;
/** 一条用例的规范落点（没显式给 target 时用它）。 */
export function caseTargetOf(item: { kind: CaseItem['kind']; id: string }): string {
  return `${CASES_DIR}/${item.kind}-${item.id}.test.mjs`;
}
/** 跑一条用例的默认命令（报告与卡片上照抄这个）。 */
export function caseCommandOf(item: { kind: CaseItem['kind']; id: string; target?: string }): string {
  return `node --test ${item.target ?? caseTargetOf(item)}`;
}


/**
 * 规整一条用例。
 *
 * **两种形态都认**（整合既有测试套件时必须要第二条）：
 * 1. **治理新增的**：带 `code`，会写到 `.pro-tester/cases/` 下（清单是它的家）；
 * 2. **仓库里既有的**：只有 `target`（例如 `test/panel-rpc.test.ts`），**不写文件、不被清理动**
 *    ——整合的第一步就是把"已经在跑的用例"登记进来，而不是把它们抄一份。
 * 两种都必须有 `purpose`：**说不清目的的用例就是维护负担**（这是清单的门槛）。
 */
export function normalizeCaseItem(raw: unknown, fallbackId: string): CaseItem | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Partial<CaseItem>;
  const purpose = typeof item.purpose === 'string' ? item.purpose.trim() : '';
  const code = typeof item.code === 'string' ? item.code : '';
  const existing = typeof item.target === 'string' && item.target.trim() !== '';
  if (!purpose || (!code.trim() && !existing)) return undefined;
  const kind = item.kind === 'e2e' ? 'e2e' : 'unit';
  /** 治理新增的（要写文件）还是仓库里既有的（只登记）。 */
  const owned = Boolean(code.trim());
  const status: CaseStatus = item.status === 'kept' || item.status === 'dropped' ? item.status : 'new';
  const id = typeof item.id === 'string' && item.id ? item.id : fallbackId;
  const target = typeof item.target === 'string' && item.target.trim() ? item.target.trim() : caseTargetOf({ kind, id });
  return {
    id,
    kind,
    purpose,
    code,
    target,
    status,
    ...(owned ? {} : { note: [item.note?.trim(), '仓库里既有'].filter(Boolean).join('；') }),
    at: typeof item.at === 'number' ? item.at : 0,
    ...(typeof item.scenarioId === 'string' && item.scenarioId ? { scenarioId: item.scenarioId } : {}),
    ...(typeof item.command === 'string' && item.command.trim() ? { command: item.command.trim() } : {}),
    ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
  };
}

/**
 * 该留在治理目录里的用例：**清单里没被淘汰的那些**（含刚新增的 `new`）。
 *
 * 反向就是第 4 条要求：治理目录下**不在这个集合里**的用例文件一律清掉（判据只有这一处，
 * 面板、工具、宿主清理读同一份）。
 */
export function managedCases(state: GovernanceState): CaseItem[] {
  return (state.cases ?? []).filter((item) => item.status !== 'dropped');
}

/** 用例清单的现状（面板与工具回执共用）。 */
export interface CaseStats {
  total: number;
  e2e: number;
  unit: number;
  /** 还没被治理评估过的（探测刚新增）。 */
  fresh: number;
  dropped: number;
  /** 该留在项目目录里的那份清单。 */
  managed: CaseItem[];
}

export function caseStats(state: GovernanceState): CaseStats {
  const all = state.cases ?? [];
  const managed = managedCases(state);
  return {
    total: all.length,
    e2e: managed.filter((item) => item.kind === 'e2e').length,
    unit: managed.filter((item) => item.kind === 'unit').length,
    fresh: managed.filter((item) => item.status === 'new').length,
    dropped: all.filter((item) => item.status === 'dropped').length,
    managed,
  };
}

/** 某条场景的用例（e2e 卡片上要能点回它覆盖的场景）。 */
export function casesOfScenario(state: GovernanceState, scenarioId: string): CaseItem[] {
  return managedCases(state).filter((item) => item.scenarioId === scenarioId);
}

/** 场景的状态名（面板与报告共用一份，别处不许再写一份中文）。 */
