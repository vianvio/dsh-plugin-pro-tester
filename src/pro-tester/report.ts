/**
 * 报告：把 run 渲染成**别人能照着复现、照着排查**的 Markdown。
 *
 * 分区是刻意的：**可复现的 bug 列表**与**未验证的怀疑**必须分开。混在一起，读的人无法判断
 * 哪一条现在就能去修、哪一条还得先验证——那份报告的价值就只剩"看起来做了很多事"。
 */
import {
  compareFindings, formatMs, isReproducible, kindLabel, scorecard, severityLabel,
  type Evidence, type Finding, type Run,
} from './model.js';

const fence = (text: string, language = ''): string => {
  // 内容里出现 ``` 时用更长的栅栏，避免把报告本身截断（命令行输出里带 markdown 是常事）。
  const longest = Math.max(3, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length + 1));
  const barrier = '`'.repeat(longest);
  return `${barrier}${language}\n${text}\n${barrier}`;
};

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
  lines.push(`*类别*：${kindLabel(finding.kind)} · *区域*：${finding.area}${where} · *证据*：${finding.evidenceLevel === 'verified' ? '✅ 已跑过' : '⚠️ 仅静态'}`);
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
  lines.push(`- 范围：${run.scope.paths.length ? run.scope.paths.map((path) => `\`${path}\``).join('、') : '（未指定）'}${run.scope.repo ? ` · 仓库 \`${run.scope.repo}\`` : ''}`);
  if (run.scope.claim) lines.push(`- 要验证的声称：${run.scope.claim}`);
  lines.push(`- 探针：${run.tasks.length} 个（${run.tasks.filter((task) => task.state === 'ok').length} 完成 / ${run.tasks.filter((task) => task.state === 'failed').length} 失败），累计跑了 ${run.tasks.reduce((sum, task) => sum + task.commandsRun, 0)} 条命令`);
  lines.push(`- 发现：${cards.total} 条（**已验证 ${cards.verified}** / 仅静态 ${cards.static}），其中阻塞 ${cards.blockers} 条`);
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
  lines.push('这些只读过代码、没有跑过。**它们不是 bug 列表**：拿去改之前，先按第一条里的方式把它变成一条能复现的证据。');
  lines.push('');
  staticOnes.forEach((finding, index) => {
    lines.push(...findingBlock(finding, run.evidence, index + 1));
    lines.push('');
  });

  lines.push('## 三、测试方案');
  lines.push('');
  lines.push(`### 单元测试（${run.plan.unit.length} 条）`);
  lines.push('');
  if (run.plan.unit.length) run.plan.unit.forEach((item, index) => lines.push(`${index + 1}. ${item}`));
  else lines.push('（还没记录。用 `tester_plan` 补：每条要能照着写出来，而不是"加一些单测"。）');
  lines.push('');
  lines.push(`### 端到端（${run.plan.e2e.length} 条）`);
  lines.push('');
  if (run.plan.e2e.length) run.plan.e2e.forEach((item, index) => lines.push(`${index + 1}. ${item}`));
  else lines.push('（还没记录。）');
  lines.push('');

  lines.push('## 四、过程');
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
    lines.push('| 任务 | 范围 | 状态 | 命令 | 发现 | 摘要 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const task of run.tasks) {
      lines.push(`| ${task.label} | ${task.area} | ${task.state}${task.error ? `（${task.error.replace(/\|/g, '\\|').slice(0, 80)}）` : ''} | ${task.commandsRun} | ${task.findingIds.length} | ${(task.summary ?? '').replace(/\|/g, '\\|').slice(0, 80)} |`);
    }
    lines.push('');
  }
  lines.push(`## 五、证据附录（${run.evidence.length} 条）`);
  lines.push('');
  run.evidence.forEach((item, index) => {
    lines.push(`**${index + 1}.** \`${item.command || '(没有命令)'}\`${item.exitCode === undefined ? '' : ` → exit ${item.exitCode}`}${item.cwd ? `（在 \`${item.cwd}\`）` : ''} · 来源 ${item.source} · ${new Date(item.at).toISOString()}`);
    lines.push(fence(item.output || '(无输出)', 'text'));
  });
  if (!run.evidence.length) lines.push('（没有归档任何证据。）');
  return lines.join('\n');
}

/** 给模型看的紧凑摘要：不塞整篇报告，只给"现在什么状态、下一步做什么"。 */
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
  if (!run.tasks.length) actions.push('还没有派过探针：用 tester_dispatch 按模块切 3–8 个任务并行跑。');
  if (run.tasks.some((task) => task.state === 'running' || task.state === 'queued')) actions.push('有探针在跑：用 tester_status 或右侧面板看进度，等它们回收。');
  if (cards.static > 0 && cards.verified === 0) actions.push(`目前 ${cards.static} 条全是"仅静态"：挑最有价值的一条，构造输入真的跑一遍，把它变成可复现的。`);
  if (cards.static > cards.verified) actions.push('"仅静态"比"已验证"多：继续验证，别急着写报告。');
  if (run.findings.some((finding) => !finding.test)) actions.push('有发现还没写"能抓住它的测试"：缺了这一条，改完还会回来。');
  if (!run.plan.unit.length || !run.plan.e2e.length) actions.push('测试方案还没记全：用 tester_plan 补单测与端到端各若干条。');
  if (cards.verified > 0 && run.plan.unit.length && run.plan.e2e.length) actions.push('材料齐了：用 tester_report 出报告（面板的"报告"页同一份）。');
  return actions;
}
