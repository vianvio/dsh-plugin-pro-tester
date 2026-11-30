/**
 * 「发现」页那颗 ⓘ 弹窗里的正文：**从动作行里搬出来的解释文案**。
 *
 * 为什么搬走：这些是"读一遍就够"的说明（每个动作干什么、仅静态是什么意思、移除意味着什么、
 * 四行筛选是四根轴），常驻在清单顶上只会把卡片推下去（真反馈：不用那么多说明文案）。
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

export function FindingsHelp({ stats, staticCount, fixable }: { stats: ChecklistStats; staticCount: number; fixable: number }) {
  const open = checkStatusLabel('open');
  const unfixed = checkStatusLabel('unfixed');
  const obsolete = checkStatusLabel('obsolete');
  return (
    <div>
      <div>
        「开始修复」把清单（{open} + {unfixed} + {obsolete}）作为一条用户消息投进当前会话，<strong>并唤醒它开始干</strong>——
        「{obsolete}」的那几条会连<strong>「场景如何改变」的复核说明与当时的命令</strong>一起投出去（原判据已经不在了，
        光说一句"场景已变"修的人无从下手）：按新场景重新判断它还在不在；
        「校验完成情况」对{open} + {unfixed}的那批按当时的证据重新执行一遍——只回答每条还在不在，不产生新问题
        （条数多时分批派，批与批自动接续，不用再点）。
      </div>
      {line(<>两个主按钮在<strong>核验中</strong>、<strong>主对话正在干活</strong>、或面板动作还没回来时一起转圈并禁用：这三种情况都表示"现在别再点了"。</>)}
      {line(
        <>
          「移除已修复」把复核成「{checkStatusLabel('fixed')}」的条目一次移出清单；每条卡片右上角的「移除」是移单条。
          移除是<strong>真的从清单里去掉</strong>（卡片当场消失）：只动清单，不删发现与证据，报告照旧完整。
        </>,
      )}
      {line(
        <>
          被移除的条目就是<strong>状态那根轴</strong>上的「已移除」那颗标签：点开能逐条「恢复」，看完点同一行的「清单」回来——
          清单上只画还没移除的那些（移除就是真的从清单里去掉）。
        </>,
      )}
      {stats.checking > 0 && line(<>正在核验 {stats.checking} 条：带「核验中…」的那几张就是它正在执行——每条结束后把结论写回它自己的状态，不用等这一批全部结束。</>)}
      {stats.obsolete > 0 &&
        line(
          <>
            其中 {stats.obsolete} 条复核为「{obsolete}」：修复/重构之后原判据或位置已经不存在，按原样复核已无从谈起——
            这不是新问题，原因写在每条卡片的「复核说明」里；这批<strong>照样进「开始修复」</strong>（带上那条说明与当时的命令），
            但不再进「校验完成情况」。
          </>,
        )}
      {staticCount > 0 && line(<>"仅静态" {staticCount} 条是只做过静态分析的怀疑，不是可复现的问题：拿去改之前先实际执行一遍。</>)}
      {stats.dismissed > 0 && line(<>已移除 {stats.dismissed} 条：只从清单里移掉，不删发现与证据（点状态那行的「已移除」能调出来、逐条恢复）。</>)}
      {fixable > 0 && line(<>还要动手的 {fixable} 条（{open} / {unfixed} / {obsolete}）——「开始修复」投的就是这批。</>)}
      {line(
        <>
          标为「{checkStatusLabel('manual')}」的条目会在卡片里直接给出<strong>确认要修 / 已解决 / 不修</strong>操作（可附补充说明）：选「确认要修」会放回修复与校验队列，选「已解决」可用上方「移除已修复」清理；已标「{checkStatusLabel('wontfix')} / {checkStatusLabel('unclear')} / {checkStatusLabel('fixed')}」的卡片展开后可点「重新打开」放回待检查。
        </>,
      )}
      {line(
        <>
          抬头是<strong>四行筛选标签</strong>，数字就是"点它只剩这一批"：<strong>状态</strong>是这条到哪一步了（清单 / {open} / {checkStatusLabel('fixed')} / {unfixed} /
          {checkStatusLabel('unclear')} / {checkStatusLabel('obsolete')} / {checkStatusLabel('wontfix')} / {checkStatusLabel('manual')} / 已移除）；<strong>证据</strong>是这条有多硬（已验证 / 仅静态 / 有用例 / 抓住）；
          <strong>类别</strong>是问题的种类（卡上那个 chip，点哪颗标签都会在卡上找到同名标签）；<strong>方向</strong>是哪个探针找出来的——
          一个方向可以找出任何类别的问题。四根轴各筛各的、可以叠加，点同一颗标签（或它那行的「全部」）回到不筛；
          每一行上的数都只算其余三根轴筛剩下的那批。
        </>,
      )}
    </div>
  );
}
