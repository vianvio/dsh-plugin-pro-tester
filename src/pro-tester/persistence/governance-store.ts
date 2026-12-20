/**
 * 治理资产的落盘：**在项目目录里**（`.pro-tester/`），统一管理、不与工程既有 `test/` 目录冲突。
 *
 * 标准化布局：
 * ```
 * <仓库>/.pro-tester/governance.json            轻量基线：核心业务场景 + 最近覆盖率快照（+ 显式淘汰记录）
 * <仓库>/.pro-tester/cases/e2e/<name>.test.mjs  端到端场景测试（文件头带 @purpose / @scenario / @command）
 * <仓库>/.pro-tester/cases/unit/<name>.test.mjs 单元测试（按模块归属组织，合并优先）
 * <仓库>/.pro-tester/tmp/<runId>/               探针一次性临时文件（与正式套件彻底隔离，批尾/清空收干净）
 * ```
 *
 * 四条纪律：
 * 1. **磁盘文件是 `.pro-tester/cases/` 的唯一真相**：绝不因为某文件未抄录在 `governance.json` 里就误删它；
 *    只有被显式标成 `dropped`、且路径位于 `.pro-tester/cases/` 下的文件才由 `pruneCases` 清理；
 * 2. **严格边界校验**：所有带 `code` 落盘的用例必须落在 `<realpath(repo)>/.pro-tester/cases/` 内，禁止 `../`、绝对路径与符号链接逃逸；
 * 3. **原子写盘 + 按仓串行队列**：`governance.json` 走 `writeFileAtomic`，同一仓库并发写通过 `mutateGovernance` 排队避免丢更新；
 * 4. **写不成就是没落盘**：目录不可写、仓库不存在或路径越界都如实抛，绝不假装记上了。
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { EMPTY_GOVERNANCE, normalizeGovernance, type GovernanceState } from '../domain/governance.js';
import {
  CASES_DIR,
  GOVERNANCE_DIR,
  caseTargetOf,
  formatCaseHeader,
  isManagedCaseTarget,
  legacyCaseTargetOf,
  managedCases,
  parseCaseHeader,
  stripScenarioHeaderLine,
  type CaseItem,
} from '../domain/governance-cases.js';

/** 治理目录（项目目录里）。 */
export function governanceDir(repo: string): string {
  return join(repo, GOVERNANCE_DIR);
}

/** 治理基线的落点（项目目录里那份 JSON）。 */
export function governancePath(repo: string): string {
  return join(governanceDir(repo), 'governance.json');
}

/** 一条用例的绝对落点。 */
export function casePathOf(repo: string, item: { kind: CaseItem['kind']; id: string; target?: string }): string {
  return join(repo, item.target ?? caseTargetOf(item));
}

const isInsideCasesDir = (repo: string, absFile: string): boolean => {
  const root = resolve(repo, CASES_DIR);
  const rel = relative(root, resolve(absFile));
  return Boolean(rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('..') && !isAbsolute(rel));
};

/** 校验待落盘用例的路径（含最近已存在祖先目录的 realpath）严格位于 `<repo>/.pro-tester/cases/` 内。 */
export function assertInsideCasesDir(repo: string, target: string): string {
  if (!isManagedCaseTarget(target)) {
    throw new Error(`用例落点越界：${JSON.stringify(target)} 必须为 ${CASES_DIR}/ 内的相对路径（禁止绝对路径或 ..）。`);
  }
  const abs = resolve(repo, target);
  if (!isInsideCasesDir(repo, abs)) {
    throw new Error(`用例落点越界：${JSON.stringify(target)} 解析后超出 ${CASES_DIR}/ 目录。`);
  }
  const realRepo = existsSync(repo) ? realpathSync(repo) : resolve(repo);
  const casesRoot = resolve(realRepo, CASES_DIR);
  const realCasesRoot = existsSync(casesRoot) ? realpathSync(casesRoot) : casesRoot;
  let probe = abs;
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const realAncestor = existsSync(probe) ? realpathSync(probe) : probe;
  const under = (root: string, candidate: string) => candidate === root || candidate.startsWith(`${root}${sep}`);
  if (!under(realRepo, realAncestor) || (existsSync(casesRoot) && realAncestor !== realRepo && !under(realCasesRoot, realAncestor))) {
    throw new Error(`用例落点越界（符号链接逃逸）：${JSON.stringify(target)} 解析到 ${realAncestor}。`);
  }
  return abs;
}

/** 对旧版 governance.json 中省略 target 的条目，若旧扁平文件存在而新分层路径不存在，则保留旧落点避免重复落盘。 */
function preserveLegacyTargets(raw: unknown, repo: string): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.cases)) return raw;
  const cases = record.cases.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    const item = entry as Record<string, unknown>;
    if (typeof item.target === 'string' && item.target.trim()) return entry;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) return entry;
    const kind: CaseItem['kind'] = item.kind === 'e2e' ? 'e2e' : 'unit';
    const legacy = legacyCaseTargetOf({ kind, id });
    const modern = caseTargetOf({ kind, id });
    if (existsSync(join(repo, legacy)) && !existsSync(join(repo, modern))) {
      return { ...item, target: legacy };
    }
    return entry;
  });
  return { ...record, cases };
}

/** 读一份治理状态；没有 / 读坏都给"空的一份"（`bad` 为 true 时附带 `error` 供调用方记 warn）。 */
export async function loadGovernance(repo: string): Promise<{ state: GovernanceState; bad: boolean; error?: string }> {
  const file = governancePath(repo);
  if (!existsSync(file)) return { state: EMPTY_GOVERNANCE(repo), bad: false };
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return { state: normalizeGovernance(preserveLegacyTargets(parsed, repo), repo), bad: false };
  } catch (error) {
    return { state: EMPTY_GOVERNANCE(repo), bad: true, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 清理结果：删了哪些、哪些没删掉（可追溯）。 */
export interface PruneReport {
  removed: string[];
  errors: { path: string; reason: string }[];
}

/**
 * 清理被显式淘汰（`status === 'dropped'`）且位于 `.pro-tester/cases/` 内的正式用例文件（含旧版扁平路径兼容）。
 *
 * 绝不碰工程自己的 `test/`，也绝不误删直接在 `.pro-tester/cases/` 中维护的其它文件（磁盘即真相）。
 */
export function pruneCases(repo: string, state: GovernanceState): PruneReport {
  const report: PruneReport = { removed: [], errors: [] };
  const active = new Set(managedCases(state).map((item) => resolve(casePathOf(repo, item))));
  const removedSet = new Set<string>();
  const tryRemove = (full: string): void => {
    if (removedSet.has(full) || active.has(full) || !isInsideCasesDir(repo, full) || !existsSync(full)) return;
    try {
      rmSync(full, { force: true });
      removedSet.add(full);
      report.removed.push(relative(repo, full).split(sep).join('/'));
    } catch (error) {
      report.errors.push({ path: full, reason: error instanceof Error ? error.message : String(error) });
    }
  };
  for (const item of state.cases ?? []) {
    if (item.status !== 'dropped') continue;
    tryRemove(resolve(casePathOf(repo, item)));
    // 兼容旧版扁平文件名（`.pro-tester/cases/<kind>-<id>.test.mjs`）：淘汰时一并收净。
    tryRemove(resolve(repo, legacyCaseTargetOf(item)));
  }
  return report;
}

/** 仅在 `.pro-tester/cases/` 边界内原子移除共享用例文件头的指定 `@scenario` 行（不删文件、不动其它场景与断言）。 */
export async function unlinkScenarioFromCaseFiles(
  repo: string,
  relPaths: readonly string[],
  scenarioId: string,
): Promise<{ updated: string[]; errors: { path: string; reason: string }[] }> {
  const updated: string[] = [];
  const errors: { path: string; reason: string }[] = [];
  for (const relPath of new Set(relPaths)) {
    try {
      const file = assertInsideCasesDir(repo, relPath);
      if (!existsSync(file)) continue;
      const raw = readFileSync(file, 'utf8');
      const next = stripScenarioHeaderLine(raw, scenarioId);
      if (next === raw) continue;
      const mode = statSync(file).mode & 0o777;
      await writeFileAtomic(file, next, { mode });
      updated.push(relPath);
    } catch (error) {
      errors.push({ path: relPath, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { updated, errors };
}

/**
 * 落盘：先把新增/更新的内联用例按标准头写进 `.pro-tester/cases/{e2e,unit}/`，
 * 再原子写入 `governance.json`，最后清理显式淘汰的 `.pro-tester/cases/` 文件。
 */
export async function saveGovernance(state: GovernanceState, testRunner?: string): Promise<PruneReport> {
  const repo = state.repo;
  mkdirSync(join(governanceDir(repo), 'cases'), { recursive: true, mode: 0o700 });
  for (const item of managedCases(state)) {
    if (!(item.code ?? '').trim()) continue;
    const target = item.target ?? caseTargetOf(item);
    const file = assertInsideCasesDir(repo, target);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const trimmed = item.code.trimEnd();
    const hasHeader = Boolean(parseCaseHeader(trimmed).purpose);
    const body = hasHeader ? `${trimmed}\n` : `${formatCaseHeader(item, testRunner)}${trimmed}\n`;
    writeFileSync(file, body, 'utf8');
  }
  // 清理无内联代码且落点在 `.pro-tester/` 下但磁盘已不存在的悬空记录（不碰仓库外部 test/ 登记与 dropped 墓碑）。
  state.cases = (state.cases ?? []).filter((item) => {
    if (item.status === 'dropped' || (item.code ?? '').trim().length > 0) return true;
    const target = (item.target ?? caseTargetOf(item)).replace(/^\.\//, '');
    if (!target.startsWith(`${GOVERNANCE_DIR}/`)) return true;
    return existsSync(resolve(repo, target));
  });
  await writeFileAtomic(governancePath(repo), `${JSON.stringify({ ...state, updatedAt: Date.now() }, null, 2)}\n`, { mode: 0o600 });
  return pruneCases(repo, state);
}

const repoQueues = new Map<string, Promise<unknown>>();

/**
 * 按仓库串行化「读 → 改 → 写」治理基线，防止 `tester_coverage` 与面板并发操作互相覆盖丢更新。
 */
export function mutateGovernance<T>(
  repo: string,
  fn: (loaded: { state: GovernanceState; bad: boolean; error?: string }) => Promise<T> | T,
): Promise<T> {
  const key = resolve(repo);
  const previous = repoQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => {
    const loaded = await loadGovernance(repo);
    return await fn(loaded);
  });
  repoQueues.set(key, next);
  next.finally(() => {
    if (repoQueues.get(key) === next) repoQueues.delete(key);
  }).catch(() => undefined);
  return next;
}
