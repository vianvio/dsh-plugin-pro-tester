/**
 * 治理资产的落盘：**在项目目录里**（`.pro-tester/`），不在 home 里。
 *
 * 口径（用户拍的）：**场景与对应的 e2e/单测用例代码要规范保留、持久化到项目目录**——它们是要跟着
 * 仓库走、要能 review、要能跑的东西，不是"某台机器上的状态"。所以：
 *
 * ```
 * <仓库>/.pro-tester/governance.json          场景（只留要做的）+ 用例清单 + 最近一次覆盖率
 * <仓库>/.pro-tester/cases/e2e-<id>.test.mjs   端到端用例（规范落点，`node --test` 直接跑）
 * <仓库>/.pro-tester/cases/unit-<id>.test.mjs  单测用例（同上）
 * ```
 *
 * 三条纪律：
 *
 * 1. **清单是唯一真相**：治理目录下只留清单里没被淘汰的用例文件，**不在清单里的一律清掉**
 *    （`pruneCases`；第 4 条要求：不带来覆盖度/质量提升的用例不许单方面增长）；
 * 2. **删之前先如实报**：清掉了哪些、为什么（不在清单里），写进回执与日志——删东西必须可追溯；
 * 3. **写不成就是没落盘**：目录不可写、仓库不存在都如实抛，绝不假装记上了。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  EMPTY_GOVERNANCE,
  normalizeGovernance,
  type GovernanceState,
} from '../domain/governance.js';
import { CASES_DIR, GOVERNANCE_DIR, caseCommandOf, caseTargetOf, managedCases, type CaseItem } from '../domain/governance-cases.js';

/** 治理目录（项目目录里）。 */
export function governanceDir(repo: string): string {
  return join(repo, GOVERNANCE_DIR);
}

/** 治理状态的落点（项目目录里那份 JSON）。 */
export function governancePath(repo: string): string {
  return join(governanceDir(repo), 'governance.json');
}

/** 一条用例的绝对落点。 */
export function casePathOf(repo: string, item: { kind: CaseItem['kind']; id: string; target?: string }): string {
  return join(repo, item.target ?? caseTargetOf(item));
}

/** 读一份治理状态；没有 / 读坏都给"空的一份"（`bad` 为 true 时调用方该留一行日志）。 */
export async function loadGovernance(repo: string): Promise<{ state: GovernanceState; bad: boolean }> {
  const file = governancePath(repo);
  if (!existsSync(file)) return { state: EMPTY_GOVERNANCE(repo), bad: false };
  try {
    return { state: normalizeGovernance(JSON.parse(readFileSync(file, 'utf8')), repo), bad: false };
  } catch {
    return { state: EMPTY_GOVERNANCE(repo), bad: true };
  }
}

/** 清理结果：删了哪些、哪些没删掉（可追溯）。 */
export interface PruneReport {
  removed: string[];
  errors: { path: string; reason: string }[];
}

/**
 * 把治理目录收缩回清单：**不在清单里的用例文件一律删掉**。
 *
 * 只扫治理目录的用例来源：`cases/` 与清单里每条用例的落点所在目录（允许自定义 `target`）。
 * **不动** `.pro-tester/` 根下那些 `<发现 id>.test.mjs`——那是「跑用例」落盘的临时用例，报告里的
 * 复现命令指着它们（那条清理由「清空」负责，见 `domain/temp-files.ts`）。
 */
export function pruneCases(repo: string, state: GovernanceState): PruneReport {
  const report: PruneReport = { removed: [], errors: [] };
  const keep = new Set(managedCases(state).filter((item) => (item.code ?? '').trim()).map((item) => casePathOf(repo, item)));
  // **只扫治理目录**：仓库里既有的测试文件（登记进来的那些）不归这条清理动——删既有测试是人的决定，
  // 走清单里的"淘汰"与 note，不由一条自动规则代劳。
  const dirs = new Set<string>([join(repo, CASES_DIR)]);
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith('.test.mjs')) continue;
      const full = join(dir, entry);
      if (keep.has(full)) continue;
      try {
        rmSync(full, { force: true });
        report.removed.push(full.slice(repo.length + 1));
      } catch (error) {
        report.errors.push({ path: full, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return report;
}

/**
 * 落盘：治理 JSON + 每条用例的代码文件，再按清单收缩目录（删掉没人认领的用例）。
 *
 * 顺序是刻意的：**先写清单、再写用例、最后清理**——反过来会在中途把还在清单里的文件删掉。
 */
export async function saveGovernance(state: GovernanceState): Promise<PruneReport> {
  const repo = state.repo;
  mkdirSync(join(governanceDir(repo), 'cases'), { recursive: true, mode: 0o700 });
  for (const item of managedCases(state)) {
    // **只写我们拥有的那份**：没有内联代码的条目是"仓库里既有"的测试文件（登记，不动它）。
    if (!(item.code ?? '').trim()) continue;
    const file = casePathOf(repo, item);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    // 用例文件带两行出处：这条是干什么的、怎么跑（人 review 时不用回去翻治理 JSON）。
    const header = `// 由 dsh-plugin-pro-tester 治理：${item.purpose}\n// 跑法：${item.command ?? caseCommandOf(item)}\n\n`;
    writeFileSync(file, `${header}${item.code.trimEnd()}\n`, 'utf8');
  }
  writeFileSync(governancePath(repo), `${JSON.stringify({ ...state, updatedAt: Date.now() }, null, 2)}\n`, { mode: 0o600 });
  return pruneCases(repo, state);
}
