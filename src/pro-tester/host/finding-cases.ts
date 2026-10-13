/**
 * **探针产出的用例自动进清单**（状态"待整合"）——把"探测只增不管"这个口子堵上。
 *
 * 口径（用户拍的）：探测与治理用**同一批**用例。探测负责"用"和"新增"，治理负责整合、去重、评估、淘汰。
 * 所以探针一产出用例（发现上的 `case`），它就必须出现在清单里，否则：
 *
 * * 治理页看不到它（`用例 0 条`），"不在清单里就清掉"这条规则也就无从谈起；
 * * 反复探测会让同一个问题攒出好几份几乎一样的复现用例，没人知道该留哪一份。
 *
 * 两条刻意的取舍：
 *
 * 1. **不复制代码**：登记时 `target` 指向「跑用例」已经落盘的那份临时文件（`code: ''`，属"仓库里既有"
 *    形态）——同一段测试代码存两份，正是"用例单方面增长"本身；等治理决定收养它时再写进 `cases/`。
 * 2. **按发现 id 幂等**：用例 id = `case_<发现 id>`，同一个发现反复回收只更新目的与命令，不重复登记。
 */
import { GOVERNANCE_DIR } from '../domain/governance-cases.js';
import { loadGovernance, saveGovernance } from '../persistence/governance-store.js';
import type { Run } from '../domain/types.js';

export interface RegisterReport {
  added: string[];
  updated: string[];
  errors: string[];
}

/**
 * 把这次回收进来的、带用例的发现登记进清单。
 *
 * 失败**不抛**（回收已经成功了，不能因为清单写不进去就把探针判成失败）：如实返回 errors，调用方留一行 warn。
 */
export async function registerFindingCases(run: Run, findingIds: readonly string[]): Promise<RegisterReport> {
  const report: RegisterReport = { added: [], updated: [], errors: [] };
  const repo = run.scope.repo;
  if (!repo || !findingIds.length) return report;
  const wanted = run.findings.filter((finding) => findingIds.includes(finding.id) && finding.case?.code.trim());
  if (!wanted.length) return report;
  try {
    const { state } = await loadGovernance(repo);
    for (const finding of wanted) {
      const id = `case_${finding.id}`;
      const target = `${GOVERNANCE_DIR}/${finding.id}.test.mjs`;
      const command = finding.case?.command ?? `node --test ${target}`;
      const purpose = `盯住这条发现：${finding.title}`;
      const existing = state.cases.find((item) => item.id === id);
      if (existing) {
        // 只更新还不属于"人的决定"的字段：目的与命令可以跟着发现走，状态与 note 不动
        //（治理已经评估过的条目，不许被下一次探测悄悄改回"待整合"）。
        // **没变就不报 updated**：否则每次回收都刷一遍"更新了 N 条"，把真正的变化淹掉。
        if (existing.purpose === purpose && existing.command === command) continue;
        existing.purpose = purpose;
        existing.command = command;
        report.updated.push(id);
        continue;
      }
      state.cases.push({
        id,
        kind: 'e2e',
        purpose,
        code: '',
        target,
        command,
        status: 'new',
        note: `探针产出（发现 ${finding.id}）；治理要决定：收养进 cases/ 还是淘汰`,
        at: Date.now(),
      });
      report.added.push(id);
    }
    await saveGovernance(state);
  } catch (error) {
    report.errors.push(error instanceof Error ? error.message : String(error));
  }
  return report;
}
