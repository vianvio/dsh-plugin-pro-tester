/**
 * 给模型看的紧凑状态：不塞整篇报告，只给"现在什么状态、下一步做什么"。
 *
 * `nextActions` 把方法论变成可执行的建议——否则模型得自己回忆流程，而"回忆"经常变成跳步。
 *
 * `tasks` 给的是**每个方向的最新一次**（`latestAttempts`）：重跑过的方向不该在状态里出现两遍
 * （那会让模型以为同一个方向有两个探针在跑）。完整历史在报告的过程一节。
 */
import { scorecard } from '../domain/finding.js';
import { checklistStats } from '../domain/checklist.js';
import { caseOutcomeOf, caseStats, isRunnable } from '../domain/case.js';
import { planStats } from '../domain/plan.js';
import { hasActiveTasks, latestAttempts } from '../domain/run.js';
import { clusterFindings, strategySummary } from './cluster.js';
import type { Run } from '../domain/types.js';

export function renderStatus(run: Run | null): string {
  if (!run) return JSON.stringify({ run: null, note: '还没有 run。用 tester_run 开一个（面板上也能新建）。' }, null, 2);
  const cards = scorecard(run);
  const attempts = latestAttempts(run);
  return JSON.stringify(
    {
      run: {
        id: run.id,
        title: run.title,
        phase: run.phase,
        scope: run.scope,
        // 报告落在哪：模型要么引用它、要么去读它——**都不该把报告正文贴回对话**（一份三万多个 token）。
        ...(run.reportAt ? { reportAt: run.reportAt } : {}),
        ...(run.reportPath ? { reportPath: run.reportPath } : {}),
      },
      scorecard: cards,
      tasks: attempts.map(({ task, attempts: times }) => ({
        id: task.id,
        label: task.label,
        area: task.area,
        state: task.state,
        commandsRun: task.commandsRun,
        findings: task.findingIds.length,
        ...(times > 1 ? { attempts: times } : {}),
        ...(task.error ? { error: task.error } : {}),
      })),
      findings: run.findings.map((finding) => ({
        id: finding.id,
        title: finding.title,
        kind: finding.kind,
        severity: finding.severity,
        area: finding.area,
        ...(finding.where ? { where: finding.where } : {}),
        evidenceLevel: finding.evidenceLevel,
        evidence: finding.evidenceIds.length,
        // 用例：能不能跑、跑出来是什么——模型据此决定"补用例 / 去跑一次"，而不是凭印象。
        // 判词取 `caseOutcomeOf`（超时与"没跑起来"在这里就是两个不同的值：它们都不是"抓住了"）。
        hasCase: isRunnable(finding.case),
        ...(finding.case?.run ? { caseRun: { outcome: caseOutcomeOf(finding.case.run), exitCode: finding.case.run.exitCode, at: finding.case.run.at } } : {}),
      })),
      cases: caseStats(run.findings),
      plan: planStats(run),
      // 待检查清单：模型看状态时就该知道"还有几条没修、几条没复核"。
      checklist: checklistStats(run),
      // 跨方向汇总：模型看状态时就该知道"哪一处被多个方向同时点到"。
      strategies: strategySummary(run),
      clusters: clusterFindings(run).slice(0, 8).map((cluster) => ({
        where: cluster.key,
        severity: cluster.severity,
        strategies: cluster.strategies,
        sources: cluster.sources.length,
        findings: cluster.findings.length,
        verified: cluster.verified,
      })),
      lastEvents: run.events.slice(-8).map((event) => `${event.phase}: ${event.message}`),
      next: nextActions(run),
    },
    null,
    2,
  );
}

/** 下一步该做什么——把方法论变成可执行的建议，而不是让模型自己回忆流程。 */
export function nextActions(run: Run): string[] {
  const cards = scorecard(run);
  const actions: string[] = [];
  if (!run.tasks.length) actions.push('还没有派过探针：直接 tester_dispatch（默认把全部方向并行放出去）；只有明确只想看某几块时才用 strategies 收窄。');
  if (hasActiveTasks(run)) actions.push('有探针正在执行：用 tester_status 或右侧面板看进度，等它们回收。');
  // 自定义探针/宿主不是分析方向（`custom` 标记，见 reporting/cluster.ts）：不该出现在"还没执行的方向"里。
  const uncovered = strategySummary(run).filter((item) => !item.custom && !item.covered);
  if (uncovered.length) actions.push(`还没执行的方向：${uncovered.map((item) => item.label).join('、')}——补派一次 tester_dispatch 就能覆盖；报告里会把它们标成"未执行"。`);
  if (cards.static > 0 && cards.verified === 0) actions.push(`目前 ${cards.static} 条全是"仅静态"：挑最有价值的一条，构造输入实际执行一遍，把它变成可复现的。`);
  if (cards.static > cards.verified) actions.push('"仅静态"比"已验证"多：继续验证，别急着写报告。');
  if (run.findings.some((finding) => !finding.test && !isRunnable(finding.case))) actions.push('有发现既没有用例、也没写"能抓住它的测试"：缺了这一条，改完还会回来。');
  // 用例覆盖：这是"用真实用例证明"的落地指标。给不出用例的要显式记一笔，别让"只有一句话"混在结论里。
  const cases = caseStats(run.findings);
  if (cases.missing > 0) actions.push(`有 ${cases.missing} 条发现没有可执行用例（只有一句话）：能写成用例的用 tester_finding 的 case 补上（代码 + 落点 + 命令）。`);
  else if (cases.runnable > cases.ran) actions.push(`有 ${cases.runnable - cases.ran} 条发现的用例还没跑过：在面板「发现」页签上点「跑用例」，输出会归档成证据。`);
  // 超时与"没跑起来"**都不算证据**：它们最容易被含糊成"跑过了"，所以单独提醒一句。
  const inconclusive = cases.timeout + cases.notRun;
  if (inconclusive > 0) actions.push(`有 ${inconclusive} 条用例没给出结论（超时 ${cases.timeout} / 没跑起来 ${cases.notRun}）：这两类都不是"现象被抓住"，先把跑法修对再算结论。`);
  // 待检查清单：修复与复核是两件事——复核只按当时的证据重新跑一遍。
  const checks = checklistStats(run);
  if (checks.unfixed > 0) actions.push(`有 ${checks.unfixed} 条复核为"仍未修复"：继续修，修完再复核。`);
  if (checks.open > 0) actions.push(`还有 ${checks.open} 条待检查项没复核：用 tester_dispatch({checks:[…]}) 复核（只回答每条还在不在，不产生新发现），面板上也有「校验完成情况」。`);
  if (checks.unclear > 0) actions.push(`有 ${checks.unclear} 条复核为"说不清"：复核者拿不准——要么补一个可执行的检查，要么人工看一眼。`);
  if (checks.obsolete > 0) actions.push(`有 ${checks.obsolete} 条复核为"场景已变"：修复/重构后原判据已经不存在，清单不再追它们（每条的原因写在复核说明里）。`);
  // 方案：面板的「方案」页签**暂时收起**（只留 TODO 占位，见 panel/tabs/plan.tsx）——所以这里不再
  // 让人去那一页点「运行」；能跑的是**发现上的用例**（上面那几条动作）。
  const plans = planStats(run);
  if (run.findings.length && (!plans.unit || !plans.e2e)) actions.push('整体测试方案还没记全：用 tester_plan 补单测与端到端各若干条（每条都要带**可执行的测试用例代码**，不是描述）。');
  else if (plans.unit + plans.e2e > plans.runnable) actions.push(`方案里有 ${plans.unit + plans.e2e - plans.runnable} 条还只是描述（没有代码）：补上用例代码——那一段代码本身就是要交付的东西。`);
  // 出报告这一步的**走向变了**：报告写进文件，进对话的是路径。所以出过报告之后要提醒的是"读它 /
  // 引用它"，而不是再让它出一次（从前那句会诱使模型把整份报告贴进对话）。
  if (run.reportPath) actions.push(`报告已经落在 ${run.reportPath}：要细节读它，交回用户的结论里引用这个路径，别把报告正文贴进对话。`);
  else if (cards.verified > 0 && run.plan.unit.length && run.plan.e2e.length) actions.push('材料齐了：用 tester_report 出报告（整份报告写进文件，回执里只给路径——面板「复制报告」拿到的是同一份）。');
  return actions;
}
