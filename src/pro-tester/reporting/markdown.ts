/**
 * 报告：把 run 渲染成**别人能照着复现、照着排查**的 Markdown。
 *
 * 分区是刻意的：**可复现的 bug 列表**与**未验证的怀疑**必须分开。混在一起，读的人无法判断
 * 哪一条现在就能去修、哪一条还得先验证——那份报告的价值就只剩"看起来做了很多事"。
 *
 * 抬头里的"范围"走 `describeScope`：逐字读 `scope.paths` 会让按提交记录开的测试显示"（未指定）"
 * ——用户勾了东西、交付物却说没有来源，这正好打在"范围要有来源"上。
 */
import { formatMs, tallyLine, taskTally } from '../domain/run.js';
import { describeScope } from '../domain/scope.js';
import { compareFindings, scorecard, severityLabel } from '../domain/finding.js';
import { isReproducible } from '../domain/evidence.js';
import { checklistOf, checklistStats, checkStatusLabel } from '../domain/checklist.js';
import { caseStats } from '../domain/case.js';
import { planStats } from '../domain/plan.js';
import { fence } from '../method/text.js';
import { clusterFindings, groupCoverage, strategySummary } from './cluster.js';
import { evidenceBlock, findingBlock, redactedEvidence } from './blocks.js';
import type { Run } from '../domain/types.js';


/** 小节编号用中文数字：报告读起来是文章，不是清单。 */
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const sectionNo = (index: number): string => CN_NUM[index] ?? String(index);

export interface ReportOptions {
  /**
   * 报告抬头里的「生成时间」。
   *
   * **默认取 `run.reportWrittenAt`**（这份报告正文是哪一刻写出来的），只有还没有过报告时才用"现在"。
   * 不这么定的话，同一份 run 每次渲染都会盖一个新时间戳——面板的「复制报告」每点一次都算"内容变了"，
   * 于是反复重写文件、反复往时间线里记"生成了报告"（真事故：那一栏永远在变，看不出报告到底更新了没有）。
   */
  generatedAt?: number;
}

export function renderReport(run: Run, options: ReportOptions = {}): string {
  const cards = scorecard(run);
  const generatedAt = options.generatedAt ?? run.reportWrittenAt ?? Date.now();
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
  // 用例覆盖：这是"用真实用例证明"的交付指标——没有它，报告读起来会像"每条都很确定"。
  const cases = caseStats(run.findings);
  if (cards.total) {
    // 「跑过」的四种判词要分开写：超时/没跑起来**不是**抓住现象（这是那次"把没跑起来记成抓住"的教训）。
    const extra = [
      cases.caught ? `抓住现象 ${cases.caught}` : '',
      cases.passing ? `通过 ${cases.passing}` : '',
      cases.timeout ? `超时 ${cases.timeout}` : '',
      cases.notRun ? `没跑起来 ${cases.notRun}` : '',
    ].filter(Boolean);
    lines.push(
      // 一句话说全：有几条发现了、其中几条带可执行用例、跑过几条（判词分档）、还剩几条只有一句话。
      `- 用例覆盖：${cards.total} 条发现里 **${cases.runnable} 条带可执行用例**${extra.length ? `；跑过 ${cases.ran} 条（${extra.join(' / ')}）` : '；一条都还没跑过'}` +
        `${cases.missing ? `；**${cases.missing} 条只有一句话（无用例）**` : ''}`,
    );
  }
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
    // 按组覆盖：**题面缺哪一类**比"哪个方向没跑"更该一眼看见（组的判据与面板同一份：`groupCoverage`）。
    const groups = groupCoverage(run).filter((item) => item.total > 0);
    if (groups.length) {
      lines.push(`覆盖按组看：${groups.map((item) => `${item.label} ${item.covered}/${item.total}${item.empty ? '（**这一类没人看**）' : ''}`).join(' · ')}`);
      lines.push('');
    }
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
  lines.push('从这次发现推出来的一份**可执行的测试方案**：每条是一段能写进仓库、能实际执行的测试用例代码。');
  lines.push('');
  lines.push('> 逐条发现的可执行用例在上面的"用例（可执行）"里（面板「发现」页签上每条能直接「跑用例」，输出按证据归档）。这一区是这批发现推出来的整体方案；面板的「方案」页签**暂时收起**（只留 TODO 占位），方案数据与工具都还在。');
  lines.push('');
  const planStats_ = planStats(run);
  // 这里**只报"有几条带可执行代码"**：方案条目没有执行入口（跑用例的入口在「发现」页签的每条发现上），
  // 从前那句"跑过 N / 失败 N / 尚未执行"是一套永远不会被执行的话术。
  if (planStats_.unit + planStats_.e2e) lines.push(`> 可运行 ${planStats_.runnable}/${planStats_.unit + planStats_.e2e}（带可执行代码的条数）。`);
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
      lines.push(`${index + 1}. **${item.title}**${where}`);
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
  run.evidence.forEach((raw, index) => {
    // 证据文本一律走 `redactedEvidence` 这一个出口：附录曾经直接打印 `item.output`，
    // 于是"证据折叠里抹了、附录里没抹"——同一份交付物上一半干净一半漏（真发现）。
    const item = redactedEvidence(raw);
    lines.push(`**${index + 1}.** \`${item.command || '(没有命令)'}\`${item.exitCode === undefined ? '' : ` → exit ${item.exitCode}`}${item.cwd ? `（在 \`${item.cwd}\`）` : ''} · 来源 ${item.source} · ${new Date(item.at).toISOString()}`);
    lines.push(fence(item.output || '(无输出)', 'text'));
  });
  if (!run.evidence.length) lines.push('（没有归档任何证据。）');
  return lines.join('\n');
}
