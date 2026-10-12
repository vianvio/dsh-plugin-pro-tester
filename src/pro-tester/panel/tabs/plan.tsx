/**
 * 「方案」页签：**功能先清掉了，页签留着写 TODO 占位**（用户拍的决定，不是漏做）。
 *
 * 为什么清：这一页原来做的是"从这批发现推出来的一整份测试方案 + 逐条运行"。但真正要的东西更靠前一步——
 * **每条发现自己带一段能跑的用例**（"用真实的用例证明问题确实存在"）。那件事已经在「发现」页签上：
 * 每条发现带 `case`（代码 + 落点 + 命令），卡片上直接「跑用例」，输出按证据归档。
 * 于是这一页的"再列一份方案 + 单独一个运行入口"就成了同一件事的第二套说法，两套说法必然分叉。
 *
 * 还留着什么：数据（`run.plan`）、工具（`tester_plan`）、报告里的方案区都还在——历史 run 读得回来，
 * 报告照旧出。只是这条面板通道暂时不通。
 *
 * TODO（下一版要做的事，按顺序）：
 * 1. 方案与发现合并成"用例"一处：方案条目要么挂到某条发现上，要么进入同一份用例清单（不再两页各说一遍）；
 * 2. 用例跑过的结论要能回灌发现（通过 = 这条路径好了 → 建议复核成已修复）；
 * 3. 回归跑：一条命令把这批用例全跑一遍（现在的入口是逐条点）；
 * 4. 这页再决定是"留作汇总视图"还是删掉——在那之前它只显示这段说明。
 */
import { planStats } from '../../domain/plan.js';
import { section } from '../parts.js';
import { COLORS } from '../theme.js';
import type { Run } from '../types.js';

export interface PlanTabProps {
  run: Run;
}

export function PlanTab({ run }: PlanTabProps) {
  const stats = planStats(run);
  return (
    <>
      {section('测试方案（暂未开放）')}
      <div style={{ fontSize: 12, color: COLORS.muted, lineHeight: 1.7 }}>
        <div style={{ color: COLORS.warn, marginBottom: 6 }}>
          这一页的功能已经清掉，先留个 TODO 占位：要的不是"再列一份方案"，而是<strong>每条发现自己带一段能跑的用例</strong>。
        </div>
        <div>现在的做法在「发现」页签：每条发现带可执行用例（代码 + 落点 + 命令），卡片上直接「跑用例」——宿主落盘真跑、输出按证据归档。</div>
        <div style={{ marginTop: 6 }}>
          记录还在：这份 run 里有单测 {stats.unit} 条 / 端到端 {stats.e2e} 条（可运行 {stats.runnable} 条），报告里照旧出。
        </div>
      </div>
    </>
  );
}
