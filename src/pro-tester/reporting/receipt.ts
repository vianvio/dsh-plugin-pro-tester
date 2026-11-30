/**
 * 出报告那一步的**回执**：一段人能读、模型能照着往下走的短文本，**不是报告本身**。
 *
 * 为什么要有这一层（用户拍的口径）：报告曾经是 `tester_report` 的返回值，于是"所有诊断出的问题"
 * 原样进了对话——一份 run 的报告三万多个 token，一次就把上下文吃干、后面的对话被截断。报告本来就该
 * 落在文件里（`domain/report-file.ts`），**进对话的只有路径**；回执要回答的是三件事：
 *
 * 1. **写哪儿了**（路径 + 大小 + 是否覆盖了上一份）——这是模型引用交付物的唯一凭据；
 * 2. **里面有什么、分区各几条**——不读文件也能说清"这次测出了什么量级"；
 * 3. **哪些方向没跑**——收窄的代价必须留在结论旁边（与报告里那一节同一份判据）。
 *
 * 这里**刻意不回声任何一条发现的标题**：那正是把上下文吃掉的写法（回执里列 40 条标题 = 又一份小报告）。
 * 要细节，读文件（回执里给了路径）。
 */
import { describeScope } from '../domain/scope.js';
import { compareFindings, scorecard } from '../domain/finding.js';
import { isReproducible } from '../domain/evidence.js';
import { caseStats } from '../domain/case.js';
import { checklistStats } from '../domain/checklist.js';
import { planStats } from '../domain/plan.js';
import { formatBytes } from '../domain/temp-files.js';
import { clusterFindings, strategySummary } from './cluster.js';
import type { ReportDelivered } from '../domain/report-file.js';
import type { Run } from '../domain/types.js';

/**
 * 交付物在哪：工具那条路（`tester_report`）与面板那条路（「复制报告」）共用**同一份形状**
 * （`domain/report-file.ts` 的 `ReportDelivered`，由 `dispatch/deliver-report.ts` 产出）。
 * 这里按最小需要取它那几项——回执只关心"落在哪、多大、覆盖了没、内容变没变"。
 */
type Delivered = Pick<ReportDelivered, 'display' | 'bytes' | 'replaced' | 'unchanged'>;

/**
 * 回执正文。
 *
 * 分区计数取的是**与报告完全同一批判据**（`scorecard` / `caseStats` / `checklistStats` / `planStats`
 * / `strategySummary`）——回执说 3 条可复现，报告里就该正好是 3 条；两处各算一遍迟早会各说各话。
 */
export function formatReportReceipt(run: Run, file: Delivered): string {
  const cards = scorecard(run);
  const cases = caseStats(run.findings);
  const checks = checklistStats(run);
  const plans = planStats(run);
  // 与报告的两大区同一份判据：一区是"能照着复现的"，二区是"只有怀疑的"。
  const reproducible = run.findings.filter(isReproducible).sort(compareFindings).length;
  const suspects = run.findings.length - reproducible;
  const lines: string[] = [];

  if (!cards.total) {
    lines.push('**这份报告里一条发现都没有**：要么这块确实干净，要么侦察范围没覆盖到真实路径——先怀疑后者。');
  } else {
    lines.push(`报告写完了：**${cards.total} 条发现**（已验证 ${cards.verified} / 仅静态 ${cards.static}，阻塞 ${cards.blockers}）。`);
  }
  lines.push('', `- 落在：\`${file.display}\`（${formatBytes(file.bytes)}${file.replaced ? '，覆盖了上一版' : ''}${file.unchanged ? '，与盘上那份一字不差、没有重写' : ''}）`);
  lines.push(`- 抬头：范围=${describeScope(run.scope)}${run.scope.claim ? `；要验证的声称=${run.scope.claim}` : ''}`);
  lines.push(`- 一、可复现的问题：${reproducible} 条；二、未验证的怀疑：${suspects} 条`);
  const clusters = clusterFindings(run).slice(0, 5);
  if (clusters.length) {
    lines.push(`- 主次（跨方向，同一处被多个来源点到的在前）：${clusters.map((cluster) => `\`${cluster.key}\`×${cluster.findings.length}`).join(' · ')}`);
  }
  // 用例覆盖：报告的硬指标是"用真实用例证明"，回执要让它一眼看见。
  lines.push(`- 用例：${cases.runnable} 条带可执行用例，跑过 ${cases.ran} 条（抓住现象 ${cases.caught} / 通过 ${cases.passing} / 超时 ${cases.timeout} / 没跑起来 ${cases.notRun}）${cases.missing ? `；**${cases.missing} 条只有一句话**` : ''}`);
  lines.push(`- 待检查项：${checks.total} 条（待检查 ${checks.open} / 已修复 ${checks.fixed} / 仍未修复 ${checks.unfixed} / 说不清 ${checks.unclear}${checks.obsolete ? ` / 场景已变 ${checks.obsolete}` : ''}）`);
  if (plans.unit + plans.e2e > 0) {
    lines.push(`- 测试方案：单测 ${plans.unit} 条 + 端到端 ${plans.e2e} 条，其中 ${plans.runnable} 条带可执行代码`);
  }

  const uncovered = strategySummary(run).filter((item) => !item.custom && !item.covered);
  if (uncovered.length) {
    lines.push('', `> 未执行的方向（${uncovered.map((item) => item.label).join('、')}）不在本次结论里——要覆盖它们就再派一次，然后重新出报告。`);
  }
  lines.push(
    '',
    '**接下来怎么用这份报告**：',
    '- 要细节（某条发现的复现步骤、根因、结论、证据原文）就**读那个文件**，别让宿主把整份报告贴回对话；',
    '- 交回给用户的结论里**引用路径**（用户点得开），不要把报告正文抄进最后一轮回复；',
    '- 用户要动手修时，面板上的「开始修复」会把按主次排好的条目清单连同这个路径投进对话。',
  );
  return lines.join('\n');
}
