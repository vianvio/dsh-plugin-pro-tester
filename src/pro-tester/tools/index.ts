/**
 * 工具的组装：七个工具各占一个文件，这里只把它们按顺序拼起来。
 *
 * 分工是刻意的：
 *
 * * `tester_run` —— **触发**。开一次测试、把范围与"要验证的声称"写下来，并回一套下一步。
 * * `tester_dispatch` —— **并行**。把范围切成任务，同时放多个子代理出去（立刻返回，面板跟踪）。
 * * `tester_finding` —— **记录**。证据等级由证据本身推，模型说"我验证过了"不算。
 * * `tester_plan` —— **方案**。单测与端到端各若干条。
 * * `tester_status` —— **看**。当前状态 + 下一步该做什么。
 * * `tester_report` —— **交**。可复现 bug 列表 + 怀疑 + 方案 + 证据附录。
 *
 * 选工具而不是只给 skill，是因为纪律写在 skill 里模型可以不加载；写进工具的**参数与返回值**里
 * 就绕不过去（比如 `tester_finding` 的等级由宿主算）。
 */
import { dispatchTool } from './dispatch.js';
import { findingTool } from './finding.js';
import { planTool } from './plan.js';
import { reportTool } from './report.js';
import { runTool } from './run.js';
import { statusTool } from './status.js';
import { strategiesTool } from './strategies.js';
import { targetsTool } from './targets.js';
import type { ToolDeps } from './shared.js';

/** 注册顺序 = 引导顺序：先开 run，再看目标与方向，再分派。 */
export const TOOL_NAMES = ['tester_run', 'tester_targets', 'tester_strategies', 'tester_dispatch', 'tester_finding', 'tester_plan', 'tester_status', 'tester_report'] as const;

export function goodTesterTools(deps: ToolDeps) {
  return [runTool(deps), targetsTool(deps), strategiesTool(deps), dispatchTool(deps), findingTool(deps), planTool(deps), statusTool(deps), reportTool(deps)];
}
