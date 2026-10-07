/**
 * 报告：把 run 渲染成**别人能照着复现、照着排查**的 Markdown。
 *
 * 分区是刻意的：**可复现的 bug 列表**与**未验证的怀疑**必须分开。混在一起，读的人无法判断
 * 哪一条现在就能去修、哪一条还得先验证——那份报告的价值就只剩"看起来做了很多事"。
 *
 * 抬头里的"范围"走 `describeScope`：提交记录那条路（`scope.targets`）必须在这里说出来。
 * 逐字读 `scope.paths` 会让一次按提交记录开的测试显示"（未指定）"——用户勾了东西，
 * 交付物却说没有来源，这正好打在"范围要有来源"上。
 */
import { describeScope, formatMs, tallyLine, taskTally } from '../domain/run.js';
import { compareFindings, kindLabel, scorecard, severityLabel } from '../domain/finding.js';
import { isReproducible } from '../domain/evidence.js';
import { checklistOf, checklistStats, checkStatusLabel } from '../domain/checklist.js';
import { planStats } from '../domain/plan.js';
import { fence } from '../method/text.js';
import { clusterFindings, strategySummary } from './cluster.js';
import type { Evidence, Finding, Run } from '../domain/types.js';


/** 小节编号用中文数字：报告读起来是文章，不是清单。 */
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const sectionNo = (index: number): string => CN_NUM[index] ?? String(index);

function evidenceBlock(evidence: Evidence[]): string[] {
  const lines: string[] = [];
  for (const item of evidence) {
    lines.push(`**\`${item.command || '(没有命令)'}\`**${item.exitCode === undefined ? '' : ` → exit ${item.exitCode}`}${item.cwd ? `（在 \`${item.cwd}\`）` : ''}`);
    lines.push(fence(item.output || '(无输出)', 'text'));
    if (item.truncated) lines.push('> 输出被截断过：完整输出请重跑上面的命令。');
  }
  return lines;
}

function findingBlock(finding: Finding, evidence: Evidence[], index: number): string[] {
  const lines: string[] = [];
  const where = finding.where ? ` · \`${finding.where}\`` : '';
  lines.push(`### ${index}. [${severityLabel(finding.severity)}] ${finding.title}`);
  lines.push(`*类别*：${kindLabel(finding.kind)} · *区域*：${finding.area}${where} · *证据*：${finding.evidenceLevel === 'verified' ? '已验证' : '仅静态'}`);
  if (finding.repro.length) {
    lines.push('', '**复现**：');
    finding.repro.forEach((step, order) => lines.push(`${order + 1}. ${step}`));
  }
  if (finding.expected) lines.push('', `**期望**：${finding.expected}`);
  if (finding.observed) lines.push('', `**实际**：${finding.observed}`);
  lines.push('', `**根因**：${finding.cause}`);
  if (finding.fix) lines.push('', `**改法**：${finding.fix}`);
  if (finding.test) lines.push('', `**能抓住它的测试**：${finding.test}`);
  const own = evidence.filter((item) => finding.evidenceIds.includes(item.id));
  if (own.length) {
    lines.push('', '<details><summary>证据（命令与输出）</summary>', '');
    lines.push(...evidenceBlock(own));
    lines.push('', '</details>');
  }
  return lines;
}

export interface ReportOptions {
  /** 报告抬头里的时间由调用方给（便于测试与"导出时刻"语义）。 */
  generatedAt?: number;
}

export function renderReport(run: Run, options: ReportOptions = {}): string {
  const cards = scorecard(run);
  const generatedAt = options.generatedAt ?? Date.now();
  const lines: string[] = [];

  lines.push(`# 测试报告：${run.title}`);
  lines.push('');
  lines.push(`- 生成时间：${new Date(generatedAt).toISOString()}`);
  lines.push(`- 范围：${describeScope(run.scope)}`);
  if (run.scope.claim) lines.push(`- 要验证的声称：${run.scope.claim}`);
  lines.push(`- ${tallyLine(taskTally(run.tasks))}，累计执行 ${run.tasks.reduce((sum, task) => sum + task.commandsRun, 0)} 条命令`);
  // 方向是覆盖面：把跑过的与没跑的都写出来——缺哪一块必须看得见。
  const summaries = strategySummary(run);
  const strategyEntries = summaries.filter((item) => !item.custom);
  const uncovered = strategyEntries.filter((item) => !item.covered);
  if (strategyEntries.length) {
    const covered = strategyEntries.filter((item) => item.covered);
    lines.push(
      `- 分析方向：${covered.map((item) => `${item.label}（${item.tasks} 探针 / ${item.facts} 条事实 / ${item.findings} 条发现）`).join('；') || '（无）'}` +
        `${uncovered.length ? `；**未执行：${uncovered.map((item) => item.label).join('、')}**` : ''}`,
    );
  }
  lines.push(`- 发现：${cards.total} 条（**已验证 ${cards.verified}** / 仅静态 ${cards.static}），其中阻塞 ${cards.blockers} 条`);
  if (run.findings.length) {
    const stats = checklistStats(run);
    lines.push(
      `- 待检查项：${stats.total} 条（待检查 ${stats.open} / 已修复 ${stats.fixed} / 仍未修复 ${stats.unfixed} / 说不清 ${stats.unclear}${stats.obsolete ? ` / 场景已变 ${stats.obsolete}` : ''}${stats.checking ? ` / **核验中 ${stats.checking}**` : ''}${stats.dismissed ? ` / 已移除 ${stats.dismissed}` : ''}）`,
    );
  }
  const first = run.events[0]?.at ?? run.createdAt;
  const last = run.events.at(-1)?.at ?? run.updatedAt;
  lines.push(`- 耗时：${formatMs(last - first)}`);
  lines.push('');
  if (cards.total === 0) {
    lines.push('> 这次测试没有记录任何发现。要么这块确实是干净的，要么侦察范围没覆盖到真实路径——**报告为空时先怀疑后者**。');
    lines.push('');
  }

  const reproducible = run.findings.filter(isReproducible).sort(compareFindings);
  const staticOnes = run.findings.filter((finding) => !isReproducible(finding)).sort(compareFindings);

  lines.push(`## 一、可复现的问题（${reproducible.length} 条）`);
  lines.push('');
  if (!reproducible.length) lines.push('（没有一条既有复现步骤、又有跑过的证据。下面那一区里的怀疑需要先验证。）');
  reproducible.forEach((finding, index) => {
    lines.push(...findingBlock(finding, run.evidence, index + 1));
    lines.push('');
  });

  lines.push(`## 二、未验证的怀疑（${staticOnes.length} 条）`);
  lines.push('');
  lines.push('这些没有可复现的证据（多为自己读代码得出的怀疑）。**它们不是 bug 列表**：拿去改之前，先按第一条里的方式把它变成一条能复现的证据。');
  lines.push('');
  staticOnes.forEach((finding, index) => {
    lines.push(...findingBlock(finding, run.evidence, index + 1));
    lines.push('');
  });

  // 汇总：多个方向的结果合到一起看——同一处被几个方向同时点到，往往是主问题。
  const clusters = clusterFindings(run);
  let sectionIndex = 3;
  if (strategyEntries.length) {
    lines.push(`## ${sectionNo(sectionIndex++)}、方向覆盖与汇总`);
    lines.push('');
    lines.push('| 方向 | 状态 | 探针 | 事实 | 发现 | 已验证 | 阻塞 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const item of strategyEntries) {
      lines.push(`| ${item.label} | ${item.covered ? '已完成' : '**未执行**'} | ${item.tasks} | ${item.facts} | ${item.findings} | ${item.verified} | ${item.blockers} |`);
    }
    lines.push('');
    if (uncovered.length) {
      lines.push(`> 未执行的方向（${uncovered.map((item) => item.label).join('、')}）不在本次结论里——要覆盖它们就再派一次。`);
      lines.push('');
    }
  }
  if (clusters.length) {
    lines.push(`## ${sectionNo(sectionIndex++)}、主次问题（跨方向）`);
    lines.push('');
    lines.push('同一处被多个来源/方向同时点到的排在前面——那是同一个根因的不同侧面。');
    lines.push('');
    lines.push('| # | 位置 | 最高严重度 | 涉及方向 | 印证 | 已验证 | 代表发现 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    clusters.slice(0, 12).forEach((cluster, index) => {
      const lead = [...cluster.findings].sort(compareFindings)[0]!;
      lines.push(`| ${index + 1} | \`${cluster.key}\` | ${severityLabel(cluster.severity)} | ${cluster.strategies.join('、')} | ${cluster.sources.length} | ${cluster.verified} | ${lead.title.replace(/\|/g, '\\|').slice(0, 70)} |`);
    });
    lines.push('');
  }
  // 待检查项：**所有**问题（含怀疑）的行动清单，带复核状态；用户删掉的条目只从清单里去掉。
  if (run.findings.length) {
    const checks = checklistOf(run);
    const stats = checklistStats(run);
    lines.push(`## ${sectionNo(sectionIndex++)}、待检查项（${checks.length} 条）`);
    lines.push('');
    lines.push(
      `> 复核状态：待检查 ${stats.open} · 已修复 ${stats.fixed} · 仍未修复 ${stats.unfixed} · 说不清 ${stats.unclear}${stats.obsolete ? ` · 场景已变 ${stats.obsolete}` : ''}` +
        `${stats.dismissed ? `；另有 ${stats.dismissed} 条被手动移除清单（报告与证据不受影响）` : ''}。复核只回答"这条还在不在"，不产生新问题。`,
    );
    lines.push('');
    for (const item of checks) {
      const finding = item.finding;
      // 场景已变用 `[-]`：它是结论（原判据已不存在），不是"还欠着"。
      const box = item.status === 'fixed' ? '[x]' : item.status === 'obsolete' ? '[-]' : '[ ]';
      const where = finding.where ? ` · \`${finding.where}\`` : '';
      const note = item.result?.note ? ` —— ${item.result.note}` : '';
      lines.push(`- ${box} [${severityLabel(finding.severity)}] ${finding.title}${where} · ${checkStatusLabel(item.status)}${note}`);
    }
    if (!checks.length) lines.push('（清单为空：所有条目都被手动移除了。）');
    lines.push('');
  }

  lines.push(`## ${sectionNo(sectionIndex++)}、测试方案`);
  lines.push('');
  lines.push('从这次发现推出来的一份**可执行的测试方案**：每条是一段能写进仓库、能实际执行的测试用例代码（面板「方案」页签上逐条可运行，输出按证据归档）。每条问题的改法与"能抓住它的测试"在上面的发现里。');
  lines.push('');
  const planStats_ = planStats(run);
  if (planStats_.unit + planStats_.e2e) lines.push(`> 可运行 ${planStats_.runnable}/${planStats_.unit + planStats_.e2e} · 跑过 ${planStats_.ran}${planStats_.failing ? ` · 失败 ${planStats_.failing}` : ''}。`);
  lines.push('');
  for (const [label, items] of [['单元测试', run.plan.unit], ['端到端', run.plan.e2e]] as const) {
    lines.push(`### ${label}（${items.length} 条）`);
    lines.push('');
    if (!items.length) {
      lines.push('（还没记录。用 `tester_plan` 补：每条必须带**可执行的测试用例代码**，不是描述。）');
      lines.push('');
      continue;
    }
    items.forEach((item, index) => {
      const where = item.target ? ` · \`${item.target}\`` : '';
      const last = item.run ? ` · 上次执行：${item.run.exitCode === 0 ? '通过' : `失败（exit ${item.run.exitCode}）`}` : ' · 尚未执行';
      lines.push(`${index + 1}. **${item.title}**${where}${last}`);
      if (item.code.trim()) lines.push('', fence(item.code, 'ts'));
      else lines.push('', '> 还只是描述（没有可执行代码）：跑不了，也就没法验收。');
      lines.push('');
    });
  }

  lines.push(`## ${sectionNo(sectionIndex++)}、过程`);
  lines.push('');
  lines.push('| 时间 | 阶段 | 发生了什么 |');
  lines.push('| --- | --- | --- |');
  for (const event of run.events.slice(-40)) {
    lines.push(`| ${new Date(event.at).toISOString().slice(11, 19)} | ${event.phase} | ${event.message.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  if (run.tasks.length) {
    lines.push('### 探针');
    lines.push('');
    // 这一节是**过程**：重跑过的方向每次都列出来（面板上那块只显示每个方向的最新一次），
    // 第几次派出去写在任务名后面，不然同一个方向会连着出现两行"失败 / 在跑"，看着像两个探针。
    lines.push('| 任务 | 范围 | 状态 | 命令 | 发现 | 摘要 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    const seen = new Map<string, number>();
    for (const task of run.tasks) {
      const key = task.strategy ?? task.id;
      const times = (seen.get(key) ?? 0) + 1;
      seen.set(key, times);
      lines.push(`| ${task.label}${times > 1 ? `（第 ${times} 次）` : ''} | ${task.area} | ${task.state}${task.error ? `（${task.error.replace(/\|/g, '\\|').slice(0, 80)}）` : ''} | ${task.commandsRun} | ${task.findingIds.length} | ${(task.summary ?? '').replace(/\|/g, '\\|').slice(0, 80)} |`);
    }
    lines.push('');
  }
  lines.push(`## ${sectionNo(sectionIndex++)}、证据附录（${run.evidence.length} 条）`);
  lines.push('');
  run.evidence.forEach((item, index) => {
    lines.push(`**${index + 1}.** \`${item.command || '(没有命令)'}\`${item.exitCode === undefined ? '' : ` → exit ${item.exitCode}`}${item.cwd ? `（在 \`${item.cwd}\`）` : ''} · 来源 ${item.source} · ${new Date(item.at).toISOString()}`);
    lines.push(fence(item.output || '(无输出)', 'text'));
  });
  if (!run.evidence.length) lines.push('（没有归档任何证据。）');
  return lines.join('\n');
}
