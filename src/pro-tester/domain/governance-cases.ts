/**
 * **用例清单**（治理的整合对象）：一条用例的形状、规整、规范落点，以及"该不该留在项目目录里"。
 *
 * 口径（用户拍的）：**探测与治理用的是同一批用例**——探测负责"用"和"新增"，治理负责整合、去重、
 * 按维护性评估、必要时淘汰。清单只有一份（写在项目目录的 `.pro-tester/governance.json`），治理目录下
 * 只留清单里没被淘汰的用例文件（不在清单里的一律清掉）。
 *
 * 与 `domain/governance.ts` 的分工：那边是**场景与覆盖率**（覆盖度的口径），这边是**用例本身**。
 */
import { defaultCaseCommand } from './case.js';
import { TEMP_DIR } from './temp-files.js';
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

export const GOVERNANCE_DIR = TEMP_DIR;
export const GOVERNANCE_FILE = `${GOVERNANCE_DIR}/governance.json`;
export const CASES_DIR = `${GOVERNANCE_DIR}/cases`;

const safeCaseId = (id: string): string => id.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'case';

/** 一条用例的规范落点（按 `e2e/` 与 `unit/` 分区落在 `.pro-tester/cases/` 下）。 */
export function caseTargetOf(item: { kind: CaseItem['kind']; id: string }): string {
  return `${CASES_DIR}/${item.kind}/${safeCaseId(item.id)}.test.mjs`;
}

/** 兼容旧版扁平落点（`.pro-tester/cases/<kind>-<id>.test.mjs`），用于旧 governance.json 读后保真与淘汰清理。 */
export function legacyCaseTargetOf(item: { kind: CaseItem['kind']; id: string }): string {
  return `${CASES_DIR}/${item.kind}-${safeCaseId(item.id)}.test.mjs`;
}

/** 校验一条用例落点是否严格位于 `.pro-tester/cases/` 目录内（纯路径判据，磁盘 realpath 校验在 governance-store）。 */
export function isManagedCaseTarget(target: string): boolean {
  const trimmed = target.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return false;
  const normalized = trimmed.replaceAll('\\', '/').replace(/^\.\//, '');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  const segments = normalized.split('/');
  if (segments.some((part) => !part || part === '.' || part === '..')) return false;
  return segments.length >= 3 && segments[0] === GOVERNANCE_DIR && segments[1] === 'cases';
}

/** 跑一条用例的默认命令（委托 `domain/case.ts` 的唯一纯函数 `defaultCaseCommand`）。 */
export function caseCommandOf(item: { kind: CaseItem['kind']; id: string; target?: string }, testRunner?: string): string {
  return defaultCaseCommand(item.target ?? caseTargetOf(item), testRunner);
}

/** 标准化用例文件头：按扩展名选注释前缀（`.py`/`.sh` 用 `#`，其余用 `//`），让磁盘文件自带元信息。 */
export function formatCaseHeader(
  item: Pick<CaseItem, 'purpose' | 'scenarioId' | 'command' | 'kind' | 'id' | 'target'>,
  testRunner?: string,
): string {
  const target = item.target ?? caseTargetOf(item);
  const prefix = /\.(?:py|sh|bash|zsh|rb|ya?ml)$/i.test(target) ? '#' : '//';
  const lines = [`${prefix} @purpose ${item.purpose.trim()}`];
  if (item.scenarioId?.trim()) lines.push(`${prefix} @scenario ${item.scenarioId.trim()}`);
  lines.push(`${prefix} @command ${item.command?.trim() || caseCommandOf(item, testRunner)}`);
  return `${lines.join('\n')}\n\n`;
}

/** 解析用例文件顶部的标准化元信息（兼容旧格式 `// 由 dsh-plugin-pro-tester 治理：` 与 `// 跑法：`）。 */
export function parseCaseHeader(text: string): { purpose?: string; scenarioId?: string; command?: string } {
  const head = text.split('\n').slice(0, 20);
  let purpose: string | undefined;
  let scenarioId: string | undefined;
  let command: string | undefined;
  for (const raw of head) {
    const line = raw.trim();
    if (!line.startsWith('//') && !line.startsWith('#')) continue;
    const body = line.replace(/^(?:\/\/|#)\s*/, '');
    if (!purpose) {
      const m = /^(?:@purpose\s+|由 dsh-plugin-pro-tester 治理：)(.+)$/.exec(body);
      if (m?.[1]?.trim()) purpose = m[1].trim();
    }
    if (!scenarioId) {
      const m = /^@scenario\s+([^\s]+)$/.exec(body);
      if (m?.[1]?.trim()) scenarioId = m[1].trim();
    }
    if (!command) {
      const m = /^(?:@command\s+|跑法：)(.+)$/.exec(body);
      if (m?.[1]?.trim()) command = m[1].trim();
    }
  }
  return {
    ...(purpose ? { purpose } : {}),
    ...(scenarioId ? { scenarioId } : {}),
    ...(command ? { command } : {}),
  };
}

/** 磁盘上真实扫描出的一条 `.pro-tester/cases/` 正式用例画像。 */
export interface SuiteCaseInfo {
  /** 相对仓库根的路径（如 `.pro-tester/cases/e2e/probe.test.mjs`）。 */
  path: string;
  kind: 'e2e' | 'unit';
  purpose: string;
  /** 文件头是否缺失 `@purpose` 规范注释。 */
  missingHeader: boolean;
  scenarioId?: string;
  command: string;
  lines: number;
  tests: number;
  asserts: number;
  /** 被测源码模块（相对路径）。 */
  modules: string[];
  /** 是否为超小碎片文件（≤2 用例且 ≤80 行）。 */
  fragment: boolean;
  /** 是否零断言。 */
  zeroAsserts: boolean;
  /** 仅检验源码正则或 mock 计数的疑似弱断言。 */
  weakAsserts?: boolean;
  /** 扁平放错位置（未归入 e2e/ 或 unit/ 子目录）。 */
  misplaced?: boolean;
}

/** 一组重复/碎片整合候选（纯数据：analysis 产出，panel 与报告消费同一份）。 */
export interface SuiteOverlapGroup {
  why: string;
  anchor: string;
  files: string[];
  suggestion: string;
}

/** 宿主对 `<repo>/.pro-tester/cases/` 的实时磁盘盘点（永不与磁盘分叉）。 */
export interface SuiteScan {
  cases: SuiteCaseInfo[];
  e2e: number;
  unit: number;
  missingHeaders: number;
  zeroAsserts: number;
  fragments: number;
  misplaced?: number;
  weakAsserts?: number;
  /** `.pro-tester/` 下未受控的野生文件/目录（不属于 config/governance/cases/reports/tmp/results）。 */
  strayFiles: string[];
  /** 野生文件总数（strayFiles 可能被截断为前 50 项）。 */
  strayTotal?: number;
  /** `.pro-tester/tmp/` 下超过 24 小时未清理的残留项。 */
  staleTmp?: string[];
  /** 重复或同模块碎片候选组。 */
  overlaps: SuiteOverlapGroup[];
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

/** 场景的状态名（面板与报告共用一份，别处不许再写一份中文）。 */
