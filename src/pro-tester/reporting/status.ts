/**
 * 给模型看的紧凑状态：不塞整篇报告，只给"现在什么状态、下一步做什么"。
 *
 * `nextActions` 把方法论变成可执行的建议——否则模型得自己回忆流程，而"回忆"经常变成跳步。
 */
import { scorecard } from '../domain/finding.js';
import { checklistStats } from '../domain/checklist.js';
import { clusterFindings, strategySummary } from './cluster.js';
import type { Run } from '../domain/types.js';

export function renderStatus(run: Run | null): string {
  if (!run) return JSON.stringify({ run: null, note: '还没有 run。用 tester_run 开一个（面板上也能新建）。' }, null, 2);
  const cards = scorecard(run);
  return JSON.stringify(
    {
      run: { id: run.id, title: run.title, phase: run.phase, scope: run.scope },
      scorecard: cards,
      tasks: run.tasks.map((task) => ({ id: task.id, label: task.label, area: task.area, state: task.state, commandsRun: task.commandsRun, findings: task.findingIds.length, ...(task.error ? { error: task.error } : {}) })),
      findings: run.findings.map((finding) => ({
        id: finding.id,
        title: finding.title,
        kind: finding.kind,
        severity: finding.severity,
        area: finding.area,
        ...(finding.where ? { where: finding.where } : {}),
        evidenceLevel: finding.evidenceLevel,
        evidence: finding.evidenceIds.length,
      })),
      plan: { unit: run.plan.unit.length, e2e: run.plan.e2e.length },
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
  if (run.tasks.some((task) => task.state === 'running' || task.state === 'queued')) actions.push('有探针在跑：用 tester_status 或右侧面板看进度，等它们回收。');
  const uncovered = strategySummary(run).filter((item) => item.strategy !== '(custom)' && !item.covered);
  if (uncovered.length) actions.push(`还没跑的方向：${uncovered.map((item) => item.label).join('、')}——补派一次 tester_dispatch 就能覆盖；报告里会把它们标成"未跑"。`);
  if (cards.static > 0 && cards.verified === 0) actions.push(`目前 ${cards.static} 条全是"仅静态"：挑最有价值的一条，构造输入真的跑一遍，把它变成可复现的。`);
  if (cards.static > cards.verified) actions.push('"仅静态"比"已验证"多：继续验证，别急着写报告。');
  if (run.findings.some((finding) => !finding.test)) actions.push('有发现还没写"能抓住它的测试"：缺了这一条，改完还会回来。');
  // 待检查清单：修复与复核是两件事——复核只按当时的证据重新跑一遍。
  const checks = checklistStats(run);
  if (checks.unfixed > 0) actions.push(`有 ${checks.unfixed} 条复核为"仍未修复"：继续修，修完再复核。`);
  if (checks.open > 0) actions.push(`还有 ${checks.open} 条待检查项没复核：用 tester_dispatch({checks:[…]}) 复核（只回答每条还在不在，不产生新发现），面板上也有「校验完成情况」。`);
  if (checks.unclear > 0) actions.push(`有 ${checks.unclear} 条复核为"说不清"：复核者拿不准——要么补一个可执行的检查，要么人工看一眼。`);
  if (!run.plan.unit.length || !run.plan.e2e.length) actions.push('测试方案还没记全：用 tester_plan 补单测与端到端各若干条。');
  if (cards.verified > 0 && run.plan.unit.length && run.plan.e2e.length) actions.push('材料齐了：用 tester_report 出报告（面板的"报告"页同一份）。');
  return actions;
}
