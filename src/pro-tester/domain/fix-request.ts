/**
 * 「开始修复」那条消息的正文：**条数 + 报告路径 + 干什么**（一行条目都不列）。
 *
 * 从 `domain/checklist.ts` 分出来：那边管**判断**（谁是待检查、谁要修、谁要复核），这里管**措辞**
 * （投出去的正文写什么）。判据只有一份，这里连标题都不列，所以不存在"裁掉了谁"。
 *
 * 两轮真反馈把这条消息削到了现在这个形状：先是"把所有诊断出的问题都插入对话，上下文过长还会被截断"，
 * 改成索引仍然不够——**用户要的是只有路径**（"59 条要处理的条目，想细报告：【路径】"）。
 * 逐条的根因 / 复现 / 期望 / 证据原文全在报告文件里，那条路径必须真实存在（由调用方先落盘保证）。
 */
import { fixTargets } from './checklist.js';
import type { Run } from './types.js';

/**
 * 「开始修复」要投出去的消息：**只有条数、报告路径、以及"干什么"**。
 *
 * ## 为什么不再列条目（真反馈："【测试专家】…59 条要处理的条目，想细报告：【路径】"）
 *
 * 这条消息是**进对话**的，而对话是有限资源。它从前把每条铺成一行（标题 + 位置 + 复核结论），
 * 40 条就是 2 400 字符、约 800 token——**每点一次「开始修复」就再进一笔**，而它列的这些信息在报告里
 * 一个字都不缺。用户的裁决很直接：**只给条数与路径，列表整个不要**。
 *
 * 所以这里只留四样东西：**有几条**（让人知道量级）、**报告在哪**（细节的唯一出处）、
 * **干什么**（逐条修 + 先归组 + 别自吹），以及那条路径必须真实存在——落盘由调用方保证
 * （面板端点先交付报告再投这条消息，见 `panel-rpc/handlers.ts` 的 `pro-tester/fix`）。
 *
 * ## 分工
 *
 * * **谁进工单**：`checklist.ts` 的 `fixTargets`（待检查 + 仍未修复 + 场景已变）——判据只有一份；
 * * **内容在哪**：`<范围根>/.pro-tester/reports/<run id>.md`（`tester_report` 与面板落的是同一份）；
 * * **这条消息不判"哪几条"**：它连标题都不列，所以不存在"裁掉了谁"这件事，也就不会再出现
 *   "还有 N 条没列，去报告里找"这种自相矛盾的话（那正是列表形态带来的问题）。
 */
export function fixRequestText(run: Run): string {
  const items = fixTargets(run);
  const obsolete = items.filter((item) => item.status === 'obsolete').length;
  const isGovernance = run.scope.mode === 'governance';
  const suiteLine = isGovernance
    ? '套件治理：合并优先于新增，统一归位到 .pro-tester/cases/（e2e/、unit/，带 @purpose/@scenario 头），复跑全绿且覆盖不降并用 tester_coverage 更新基线。'
    : '回归用例优先合并进 .pro-tester/cases/ 对应模块文件，勿新建碎片文件。';
  return [
    `【测试专家】「${run.title}」有 ${items.length} 条要处理的条目${obsolete ? `（其中 ${obsolete} 条已复核为「场景已变」）` : ''}，想细报告：${run.reportPath ?? '（这份 run 还没出过报告——先 `tester_report` 落一份）'}`,
    '',
    isGovernance ? '请逐条落地治理项。' : '请逐条修复。',
    '动手前先归组：多条问题可能共享同一个改动点，先按根因归类改一次，别逐条打补丁；改完说清覆盖（或牵连）了哪几条并核对无回退。',
    suiteLine,
    '每条用 tester_resolve 写回归宿：fixed / wontfix（写具体理由）/ manual（写清要拍板什么及文件行号）。',
    '修完不要自己宣布通过。',
  ].join('\n');
}
