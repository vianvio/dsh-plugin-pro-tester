/**
 * 「开始修复」那条消息的正文：把清单变成一份**能照着干**的工单。
 *
 * 从 `domain/checklist.ts` 分出来：那边管**判断**（谁是待检查、谁要修、谁要复核），这里管**措辞**
 * （投出去的正文写什么、有上限时先保住谁）。消息越长越容易长成"报告的副本"，而它是**工单**——
 * 只有"干什么、别自吹"两件事。
 *
 * 要投哪些条目**不在这里判断**：来自 `checklist.ts` 的 `fixTargets`（待检查 + 仍未修复 + 场景已变）。
 * 从前这里自己写过一份 `open | unfixed` 的筛选——正是那一份把"场景已变"整个漏掉了。
 */
import { checkStatusLabel, fixTargets } from './checklist.js';
import type { CheckItem } from './checklist.js';
import type { Run } from './types.js';

/**
 * 有上限时的取法：**只裁别的，「场景已变」的永远带上**（用户拍的口径）。
 *
 * 它们带着"场景怎么变的"原文，却常常在排序里不靠前（严重度不高、类别不显眼）——被裁掉就等于又变回
 * "一句话都没说清"：与它们从前被整类漏掉是同一个错，只是换成了上限这个出口。
 */
export function capFixes(items: CheckItem[], limit: number): CheckItem[] {
  return [...items.slice(0, limit), ...items.slice(limit).filter((item) => item.status === 'obsolete')];
}

/**
 * 「开始修复」要投出去的消息。
 *
 * 三类一起投：待检查（`open`）、仍未修复（`unfixed`）、**场景已变（`obsolete`）**。最后那一类必须带上
 * **场景怎么变的**——只写一句「场景已变」，修的人不知道原来是什么、现在变成了什么，只能当成"已经没事
 * 了"（那正是它从前被排除时的效果）。所以每条都带上面那段 `obsoleteBlock`：复核说明 + 当初跑的命令。
 *
 * 有上限：消息会进会话的持久记录，它是**工单**，不是报告的副本。
 */
export function fixRequestText(run: Run, limit = 40): string {
  const items = fixTargets(run);
  const kept = capFixes(items, limit);
  const obsolete = kept.filter((item) => item.status === 'obsolete').length;
  const rescued = kept.length - limit;
  const dropped = items.length - kept.length;
  // 裁掉了什么要如实说：工单上少一条，看的人以为"就这些"。
  const cut = rescued > 0
    ? `；这里列出前 ${limit} 条，另外把排序靠后被裁掉的 ${rescued} 条「场景已变」补了回来`
    : dropped > 0
      ? `，这里列出前 ${limit} 条（还有 ${dropped} 条没列，用「复制报告」看全部）`
      : '';
  const lines = kept.map((item, index) => {
    const finding = item.finding;
    const parts = [
      // 复核过的条目在标题后标出结论：修的人要能一眼看出哪几条带着"已经验过一遍"的上下文。
      `${index + 1}. [${finding.severity}] ${finding.title}${item.status === 'open' ? '' : `（复核结论：${checkStatusLabel(item.status)}）`}`,
      finding.where ? `   位置：${finding.where}` : '',
      `   根因：${finding.cause}`,
      finding.repro.length ? `   复现：${finding.repro.join(' / ')}` : '',
      finding.expected ? `   期望：${finding.expected}` : '',
      finding.observed ? `   实际：${finding.observed}` : '',
      ...obsoleteBlock(run, item),
    ];
    return parts.filter(Boolean).join('\n');
  });
  return [
    `【测试专家】「${run.title}」有 ${items.length} 条要处理的条目（按主次排序${cut}）${obsolete ? `——其中 ${obsolete} 条已复核为「场景已变」：原判据/位置已经不在了，每条下面写了"场景如何改变"` : ''}：`,
    '',
    ...lines,
    '',
    // 这条消息是**给模型干活的工单**：只留"干什么、别自吹"。复核怎么走是用户自己在面板上的操作，
    // 不该塞进模型的任务里（真反馈：后半句多余）。也不用 markdown（这条消息以纯文本呈现）。
    // 还有一条真反馈：多条问题常常共享同一个改动点（同一处判据 / 同一张表 / 同一段编排），
    // 逐条打补丁的结果往往是同一规则又写一份——所以先归组、共享点只改一次，并说清覆盖了哪几条。
    '请逐条修复。',
    '动手前先归组：多条问题可能共享同一个改动点（同一处判据 / 同一张表 / 同一段编排）。先按根因归类，把共享点改一次，别逐条打补丁——逐条补出来的，往往就是同一规则的第二份实现。',
    '改完对照每条的来源与复现，说清这次改动覆盖（或牵连）了哪几条，没动的单独列出来；被牵连到的条目要回去确认没有回退。',
    '修完不要自己宣布通过。',
  ].join('\n');
}

/**
 * 「场景已变」那几条的补充块：**怎么变的**（复核说明）+ **凭什么这么说**（当初跑的命令）。
 *
 * 复核说明是复核者写的一句话（契约里要求写清"原来的什么不存在了、现在是什么形状"，具体到新的位置 /
 * 名字 / 接口，见 `dispatch/check.ts` 的 `obsolete` 那段）；更早的结论可能没写，那就**如实说没写**，
 * 不替它编一句——修的人要能分清"证据不足"与"场景确实变了"。
 */
function obsoleteBlock(run: Run, item: CheckItem): string[] {
  if (item.status !== 'obsolete') return [];
  const ids = item.result?.evidenceIds ?? [];
  const commands = run.evidence.filter((evidence) => ids.includes(evidence.id)).map((evidence) => evidence.command);
  return [
    `   场景如何改变：${item.result?.note ?? '那条复核没写说明——只能看它当时跑的命令与输出'}`,
    commands.length ? `   复核依据（当时的命令）：${commands.join(' ；')}` : '',
    '   原判据/位置已经不在了：按上面的新场景重新判断这条问题还在不在——在就按新位置修，不在就说明依据。',
  ];
}
