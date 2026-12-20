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
  /** 覆盖哪条场景（e2e 应该都有；单测可以没有；兼容旧单值，多场景完整列表见 `scenarioIds`）。 */
  scenarioId?: string;
  /** 共享模块绑定的多条场景 id（去重保序，各自独占一行 `// @scenario <id>`）。 */
  scenarioIds?: string[];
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

const HEADER_LINE_LIMIT = 20;
const SCENARIO_ID_RE = /^[a-zA-Z0-9._-]+$/;

/** 读取一条用例绑定的全部场景 id（去重保序；兼容旧单值 `scenarioId` 与新多值 `scenarioIds`）。 */
export function caseScenarioIds(item: { scenarioId?: string; scenarioIds?: readonly string[] }): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw?: string): void => {
    const id = raw?.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  if (item.scenarioId) push(item.scenarioId);
  if (Array.isArray(item.scenarioIds)) for (const id of item.scenarioIds) push(id);
  return out;
}

/** 从文件头前 20 行移除指定的 `// @scenario <id>`（或 `# @scenario <id>`）指令行，保留其余内容与换行。 */
export function stripScenarioHeaderLine(text: string, scenarioId: string): string {
  const target = scenarioId.trim();
  if (!target) return text;
  const lines = text.split('\n');
  const next: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]!;
    if (i < HEADER_LINE_LIMIT) {
      const line = raw.replace(/\r$/, '').trim();
      if (line.startsWith('//') || line.startsWith('#')) {
        const body = line.replace(/^(?:\/\/|#)\s*/, '');
        const m = /^@scenario\s+([^\s]+)$/.exec(body);
        if (m?.[1] === target) continue;
      }
    }
    next.push(raw);
  }
  return next.join('\n');
}

/** 标准化用例文件头：按扩展名选注释前缀（`.py`/`.sh` 用 `#`，其余用 `//`），支持多行 `@scenario` 绑定。 */
export function formatCaseHeader(
  item: Pick<CaseItem, 'purpose' | 'scenarioId' | 'scenarioIds' | 'command' | 'kind' | 'id' | 'target'>,
  testRunner?: string,
): string {
  const target = item.target ?? caseTargetOf(item);
  const prefix = /\.(?:py|sh|bash|zsh|rb|ya?ml)$/i.test(target) ? '#' : '//';
  const lines = [`${prefix} @purpose ${item.purpose.trim()}`];
  for (const id of caseScenarioIds(item)) lines.push(`${prefix} @scenario ${id}`);
  lines.push(`${prefix} @command ${item.command?.trim() || caseCommandOf(item, testRunner)}`);
  return `${lines.join('\n')}\n\n`;
}

/** 解析用例文件顶部的标准化元信息（支持多行 `// @scenario <id>`，兼容旧注释格式）。 */
export function parseCaseHeader(text: string): {
  purpose?: string;
  scenarioId?: string;
  scenarioIds?: string[];
  invalidScenarios?: string[];
  command?: string;
} {
  const head = text.split('\n').slice(0, HEADER_LINE_LIMIT);
  let purpose: string | undefined;
  const scenarioIds: string[] = [];
  const invalidScenarios: string[] = [];
  let command: string | undefined;
  for (const raw of head) {
    const line = raw.trim();
    if (!line.startsWith('//') && !line.startsWith('#')) continue;
    const body = line.replace(/^(?:\/\/|#)\s*/, '');
    if (!purpose) {
      const m = /^(?:@purpose\s+|由 dsh-plugin-pro-tester 治理：)(.+)$/.exec(body);
      if (m?.[1]?.trim()) purpose = m[1].trim();
    }
    const sc = /^@scenario(?:\s+(.*))?$/.exec(body);
    if (sc) {
      const value = sc[1]?.trim() ?? '';
      if (!value) {
        if (!invalidScenarios.includes('（空）')) invalidScenarios.push('（空）');
      } else if (!SCENARIO_ID_RE.test(value)) {
        if (!invalidScenarios.includes(value)) invalidScenarios.push(value);
      } else if (!scenarioIds.includes(value)) {
        scenarioIds.push(value);
      }
    }
    if (!command) {
      const m = /^(?:@command\s+|跑法：)(.+)$/.exec(body);
      if (m?.[1]?.trim()) command = m[1].trim();
    }
  }
  return {
    ...(purpose ? { purpose } : {}),
    ...(scenarioIds[0] ? { scenarioId: scenarioIds[0] } : {}),
    ...(scenarioIds.length ? { scenarioIds } : {}),
    ...(invalidScenarios.length ? { invalidScenarios } : {}),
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
  /** 首个场景 id（向后兼容旧消费方；多场景完整列表见 `scenarioIds`）。 */
  scenarioId?: string;
  /** 文件头声明的全部场景 id（按出现顺序去重）。 */
  scenarioIds?: string[];
  /** 端到端用例是否缺失有效的 `@scenario` 绑定（仅 `kind === 'e2e'` 为 true）。 */
  missingScenario?: boolean;
  /** 语法无效或未在 `governance.json` 中登记的 `@scenario` 声明。 */
  invalidScenarios?: string[];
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
  /** 端到端用例缺失有效 `@scenario` 绑定的文件数。 */
  missingScenarios?: number;
  /** 含无效或未登记 `@scenario` 声明的文件数。 */
  invalidScenarios?: number;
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
  const normalizedIds = caseScenarioIds({
    scenarioId: typeof item.scenarioId === 'string' ? item.scenarioId : undefined,
    scenarioIds: Array.isArray(item.scenarioIds) ? item.scenarioIds.filter((entry): entry is string => typeof entry === 'string') : undefined,
  });
  return {
    id,
    kind,
    purpose,
    code,
    target,
    status,
    ...(owned ? {} : { note: [item.note?.trim(), '仓库里既有'].filter(Boolean).join('；') }),
    at: typeof item.at === 'number' ? item.at : 0,
    ...(normalizedIds[0] ? { scenarioId: normalizedIds[0] } : {}),
    ...(normalizedIds.length > 1 ? { scenarioIds: normalizedIds } : {}),
    ...(typeof item.command === 'string' && item.command.trim() ? { command: item.command.trim() } : {}),
    ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
  };
}

const normRelTarget = (target?: string): string => (target ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '');

/**
 * 拒绝场景的共享判据（纯函数，面板与 `tester_coverage` 共用）：
 * - 单场景用例照旧标记 `dropped`（由 `saveGovernance` / `pruneCases` 清理磁盘文件）；
 * - 共享多场景用例绝不误删：保留文件与其他场景，仅解除被拒绝场景的绑定并登记待更新文件头。
 */
export function applyScenarioRejection(
  state: GovernanceState,
  scenarioId: string,
  diskCases: readonly Pick<SuiteCaseInfo, 'path' | 'kind' | 'purpose' | 'scenarioId' | 'scenarioIds'>[],
  nextCaseId: () => string,
  now = Date.now(),
): { unlinkFiles: string[]; retainedCases: string[] } {
  state.scenarios = state.scenarios.filter((item) => item.id !== scenarioId);
  const diskByPath = new Map<string, Pick<SuiteCaseInfo, 'path' | 'kind' | 'purpose' | 'scenarioId' | 'scenarioIds'>>();
  for (const disk of diskCases) diskByPath.set(normRelTarget(disk.path), disk);

  const unlinkFiles = new Set<string>();
  const retainedCases = new Set<string>();

  for (const item of state.cases) {
    const ids = caseScenarioIds(item);
    const target = normRelTarget(item.target ?? caseTargetOf(item));
    const disk = diskByPath.get(target);
    const diskIds = disk ? caseScenarioIds(disk) : [];
    const hasRejectedBinding = ids.includes(scenarioId);
    if (!hasRejectedBinding) continue;

    const otherItemIds = ids.filter((id) => id !== scenarioId);
    const otherDiskIds = diskIds.filter((id) => id !== scenarioId);
    const hasOtherActiveAtPath = state.cases.some((other) => {
      if (other === item || other.status === 'dropped') return false;
      if (normRelTarget(other.target ?? caseTargetOf(other)) !== target) return false;
      const otherIds = caseScenarioIds(other);
      return otherIds.length === 0 || otherIds.some((id) => id !== scenarioId);
    });

    if (otherItemIds.length > 0) {
      item.scenarioId = otherItemIds[0];
      if (otherItemIds.length > 1) item.scenarioIds = otherItemIds;
      else delete item.scenarioIds;
      if (item.code.trim()) item.code = stripScenarioHeaderLine(item.code, scenarioId);
      item.at = now;
      if (disk && diskIds.includes(scenarioId)) unlinkFiles.add(disk.path);
      retainedCases.add(disk?.path ?? target);
    } else if (hasOtherActiveAtPath) {
      item.status = 'dropped';
      item.at = now;
      if (disk && diskIds.includes(scenarioId)) unlinkFiles.add(disk.path);
      retainedCases.add(disk?.path ?? target);
    } else if (otherDiskIds.length > 0) {
      item.scenarioId = otherDiskIds[0];
      if (otherDiskIds.length > 1) item.scenarioIds = otherDiskIds;
      else delete item.scenarioIds;
      if (item.code.trim()) item.code = stripScenarioHeaderLine(item.code, scenarioId);
      item.at = now;
      if (disk) unlinkFiles.add(disk.path);
      retainedCases.add(disk?.path ?? target);
    } else {
      item.status = 'dropped';
      item.at = now;
    }
  }

  for (const disk of diskCases) {
    const diskIds = caseScenarioIds(disk);
    if (!diskIds.includes(scenarioId)) continue;
    const rel = normRelTarget(disk.path);
    const otherDiskIds = diskIds.filter((id) => id !== scenarioId);
    const activeEntries = state.cases.filter(
      (item) => item.status !== 'dropped' && normRelTarget(item.target ?? caseTargetOf(item)) === rel,
    );
    if (otherDiskIds.length > 0 || activeEntries.length > 0) {
      for (const entry of activeEntries) {
        if (entry.code.trim()) entry.code = stripScenarioHeaderLine(entry.code, scenarioId);
      }
      unlinkFiles.add(disk.path);
      retainedCases.add(disk.path);
      continue;
    }
    const already = state.cases.find((item) => normRelTarget(item.target ?? caseTargetOf(item)) === rel);
    if (already) {
      already.status = 'dropped';
      already.at = now;
    } else {
      state.cases.push({
        id: nextCaseId(),
        kind: disk.kind,
        purpose: disk.purpose,
        code: '',
        target: disk.path,
        scenarioId,
        status: 'dropped',
        at: now,
      });
    }
  }

  return { unlinkFiles: [...unlinkFiles], retainedCases: [...retainedCases] };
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
