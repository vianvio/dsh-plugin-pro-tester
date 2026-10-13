/**
 * 「开始治理」投进主对话的那段正文（与「开始修复」同一条链路：`notifyMainSession`）。
 *
 * 单独成文件是因为它是**一段话**（任务书），与"覆盖率怎么算、缺口是哪些"那套判据不是一回事；
 * 判据仍在 `domain/governance.ts`，这里只负责把它说成给模型看的中文。
 */
import { COVERAGE_TARGETS, governanceSummary, governanceVerdicts, percent, scenarioRateLabel, scenarioStats, type GovernanceState } from './governance.js';
import type { OverlapGroup } from '../analysis/case-overlaps.js';

export function governanceRequestText(state: GovernanceState, overlaps: readonly OverlapGroup[] = []): string {
  const stats = scenarioStats(state);
  const verdicts = governanceVerdicts(state);
  const summary = governanceSummary(state);
  const lines: string[] = [];
  lines.push(`# 测试方案治理：${state.repo}`);
  lines.push('');
  lines.push(`现状：场景 ${summary.scenarioCount} 个（已确认 ${summary.confirmed}）· 场景覆盖率 ${scenarioRateLabel(stats)} · 端到端覆盖率 ${percent(summary.e2e)} · 总覆盖率 ${percent(summary.total)}`);
  lines.push(`用例：${summary.cases} 条（可运行 ${summary.runnableCases} 条）`);
  lines.push('');
  lines.push('## 目标（做完之前不要停）');
  lines.push('1. **端到端场景全覆盖**：已确认的场景每一个都要有能跑的端到端用例；');
  lines.push(`2. **代码覆盖率**：端到端场景全跑过之后 ≥ ${percent(COVERAGE_TARGETS.e2e)}，加上单测 ≥ ${percent(COVERAGE_TARGETS.total)}（数字必须来自真跑过的覆盖率命令）。`);
  lines.push('');
  lines.push('## 按这个顺序做');
  lines.push('1. **设计场景（业务链路）**：把"这份仓库对外承诺的事"拆成一条条端到端场景（每条：名字 + 步骤 + 验收点），');
  lines.push('   用 `tester_coverage` **先只交候选**（status=proposed），在对话里逐条问我"要不要"——**我不确认的不算数**；');
  lines.push('2. **确认之后补覆盖**：每条确认的场景都要有端到端用例（`tester_plan` 或发现上的 `case`），跑过、把输出留下，再用 `tester_coverage` 写进 coveredBy；');
  lines.push('3. **量覆盖率**：真跑一次覆盖率（端到端一套、加上单测一套），把命令与输出交给 `tester_coverage`；');
  lines.push('4. **反复探测留下的用例堆要一起治**：重复的合并、失效的淘汰、老用例的兼容性（还能不能跑）与可用性（断言的是不是正确行为）逐条过一遍——');
  lines.push('   目标不是"用例更多"，是"确认过的场景全覆盖 + 覆盖率达到下限"。');
  lines.push('');
  lines.push('## 重复用例（探测必然产物：**同一件事被两份测试**）');
  if (overlaps.length) {
    lines.push(`机械扫出 ${overlaps.length} 组候选（同模块 / 标题撞车）。逐组处置，**合并优先于新增**：`);
    for (const group of overlaps.slice(0, 12)) {
      lines.push(`* ${group.why}：\`${group.anchor}\` → ${group.caseIds.join('、')}`);
    }
    lines.push('处置口径：重复的**并成一份**（并完复跑，覆盖不许掉）；一份走主路径、一份补分支的，把"为什么两份都要"写进 note；说不清目的的淘汰。');
  } else {
    lines.push('机械扫描没发现明显重复（同模块 / 标题撞车）——但"看着不像"不等于"真的不重复"，逐条读目的仍然要做。');
  }
  lines.push('');
  lines.push('## 现在的缺口');
  if (stats.pending.length) lines.push(`* 待你与我确认的候选场景（${stats.pending.length}）：${stats.pending.map((item) => item.name).join('、')}`);
  if (stats.gaps.length) lines.push(`* 已确认但没有覆盖的场景（${stats.gaps.length}）：${stats.gaps.map((item) => item.name).join('、')}`);
  if (!stats.pending.length && !stats.gaps.length) lines.push('* 场景这一侧没有明显缺口——把覆盖率量出来，再看代码侧的缺口。');
  lines.push(`* 覆盖率：${verdicts.e2e.text}；${verdicts.total.text}`);
  lines.push('');
  lines.push('过程中每一步都直接跟我确认（尤其是场景清单与"要不要补这条"），别攒到最后一次性问我。');
  return lines.join('\n');
}
