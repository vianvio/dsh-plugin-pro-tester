/**
 * 「发现」页那颗 ⓘ 弹窗里的正文：**从动作行里搬出来的解释文案**。
 *
 * 为什么搬走：这些是"读一遍就够"的说明（每个动作干什么、仅静态是什么意思、移除意味着什么、
 * 两行筛选是两根轴），常驻在清单顶上只会把卡片推下去（真反馈：不用那么多说明文案）。
 * 页面上留给**当前状态**（抬头那行统计、卡片上的 chip、按钮上的 loading），解释按需展开。
 *
 * 现在它住在一个**全局弹窗**里（`../help-tip.tsx`），所以可以写得完整些：一句一段、正常字号，
 * 颜色比背景注解亮一档。
 *
 * 里面的数字全是**这一份 run 的现状**（domain 的统计与列表长度）：文案会跟着状态变，
 * 不在这里另算一套判据——状态名也一律取 `domain/checklist.ts` 的 `checkStatusLabel`。
 */
import type { ReactNode } from 'react';
import { checkStatusLabel, type ChecklistStats } from '../domain/checklist.js';

/** 弹窗里的一段：统一行距，省得每个 <div> 各写一遍样式。 */
const line = (children: ReactNode) => (
  <div style={{ marginTop: 8 }}>{children}</div>
);

export function FindingsHelp({ stats, staticCount, todo }: { stats: ChecklistStats; staticCount: number; todo: number }) {
  const open = checkStatusLabel('open');
  const unfixed = checkStatusLabel('unfixed');
  return (
    <div>
      <div>
        「开始修复」把清单（{open} + {unfixed}）作为一条用户消息投进当前会话，<strong>并唤醒它开始干</strong>；
        「校验完成情况」对同一批按当时的证据重新执行一遍——只回答每条还在不在，不产生新问题
        （条数多时分批派，批与批自动接续，不用再点）。
      </div>
      {line(<>两个主按钮在<strong>核验中</strong>、<strong>主对话正在干活</strong>、或面板动作还没回来时一起转圈并禁用：这三种情况都表示"现在别再点了"。</>)}
      {line(
        <>
          「移除已修复」把复核成「{checkStatusLabel('fixed')}」的条目一次移出清单；每条卡片右上角的「移除」是移单条。
          移除是<strong>真的从清单里去掉</strong>（卡片当场消失）：只动清单，不删发现与证据，报告照旧完整。
        </>,
      )}
      {line(<>被移除的条目收在清单上方那颗「已移除 N」里：点开就能逐条「恢复」，再点「回到清单」切回来。</>)}
      {stats.checking > 0 && line(<>正在核验 {stats.checking} 条：带「核验中…」的那几张就是它正在执行——每条结束后把结论写回它自己的状态，不用等这一批全部结束。</>)}
      {stats.obsolete > 0 &&
        line(
          <>
            其中 {stats.obsolete} 条复核为「{checkStatusLabel('obsolete')}」：修复/重构之后原判据或位置已经不存在，按原样复核已无从谈起——
            这不是新问题，原因写在每条卡片的「复核说明」里。
          </>,
        )}
      {staticCount > 0 && line(<>"仅静态" {staticCount} 条是只做过静态分析的怀疑，不是可复现的问题：拿去改之前先实际执行一遍。</>)}
      {stats.dismissed > 0 && line(<>已移除 {stats.dismissed} 条：只从清单里移掉，不删发现与证据（点清单上方的「已移除」能调出来、逐条恢复）。</>)}
      {todo > 0 && line(<>还要动手的 {todo} 条（{open} 或 {unfixed}）。</>)}
      {line(
        <>
          <strong>类别</strong>是问题的种类（卡上那个 chip，两行里点哪个都会在卡上找到同名标签）；<strong>方向</strong>是哪个探针找出来的——
          一个方向可以找出任何类别的问题，所以两行要分开看，也可以叠加着筛。
        </>,
      )}
    </div>
  );
}
