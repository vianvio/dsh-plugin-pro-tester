/**
 * 工具的组装：九个工具各占一个文件，这里只把它们按顺序拼起来，并给每个工具包一层**入口留痕**。
 *
 * 分工是刻意的：
 *
 * * `tester_run` —— **触发**。开一次测试（按提交记录 / 按描述 / 测试套件治理），把范围与声称写下来。
 * * `tester_dispatch` —— **并行**。把范围切成任务，同时放多个子代理出去（立刻返回，面板跟踪）。
 * * `tester_finding` —— **记录**。证据等级由证据本身推，模型说"我验证过了"不算。
 * * `tester_coverage` —— **基线与套件**。核心端到端场景（与用户确认过才算）+ 覆盖率数字 + `.pro-tester/cases/` 规范落盘/淘汰。
 * * `tester_resolve` —— **归宿**。把每条问题的结论写回清单（修掉 / 不修（带理由）/ 需人工确认）。
 * * `tester_status` —— **看**。当前状态 + 下一步该做什么。
 * * `tester_report` —— **交**。可复现 bug 列表 + 怀疑 + 证据附录。
 *
 * 选工具而不是只给 skill，是因为纪律写在 skill 里模型可以不加载；写进工具的**参数与返回值**里
 * 就绕不过去（比如 `tester_finding` 的等级由宿主算）。
 */
import { coverageTool } from './coverage.js';
import { dispatchTool } from './dispatch.js';
import { findingTool } from './finding.js';
import { reportTool } from './report.js';
import { resolveTool } from './resolve.js';
import { runTool } from './run.js';
import { statusTool } from './status.js';
import { strategiesTool } from './strategies.js';
import { targetsTool } from './targets.js';
import { sessionOf, type ToolDeps, type ToolExec } from './shared.js';

/** 注册顺序 = 引导顺序：先开 run，再看目标与方向，再分派。 */
export const TOOL_NAMES = ['tester_run', 'tester_targets', 'tester_strategies', 'tester_dispatch', 'tester_finding', 'tester_coverage', 'tester_resolve', 'tester_status', 'tester_report'] as const;

/**
 * 关键参数的短摘要：只留形状与几个字，别把整段用例代码写进日志。
 *
 * 工具是模型的入口，"发生了什么"要能对得上：谁（sessionId）、调了哪个工具、带了什么。
 */
function summarizeArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  const summary: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (typeof value === 'string') summary[key] = value.length > 80 ? `${value.slice(0, 80)}…（${value.length} 字）` : value;
    else if (typeof value === 'number' || typeof value === 'boolean') summary[key] = value;
    else if (Array.isArray(value)) {
      // 短字符串数组列出来（`strategies: [...]` 这种要让"被拒的是哪个 id"看得见），
      // 其余的只记形状：用例代码、任务数组不该整段进日志。
      const short = value.length <= 8 && value.every((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean');
      summary[key] = short ? value.map((item) => (String(item).length > 40 ? `${String(item).slice(0, 40)}…` : item)) : `[${value.length} 项]`;
    } else if (value && typeof value === 'object') summary[key] = '{…}';
  }
  return summary;
}

/**
 * 给每个工具包一层**入口留痕**：调了什么、带什么、成没成。
 *
 * 为什么放在这里（而不是每个 execute 里写一遍）：九个工具共用同一条纪律。`ToolDeps.log` 从前只被
 * 转发给分派层，工具自己被拒/校验失败时零留痕（真发现 f_f2dbbd1a：7 次调用只有 tester_run 留了 1 行）。
 *
 * 注意：**schema 层的参数拒绝发生在宿主工具管线里、`execute` 之前**——插件在这里看不到那种失败，
 * 也就不假装记到了；这里能保证的是"进到插件里的每一次调用与每一次抛出"都有一行。
 */
function traced<T extends { name: string; execute: (args: never, exec: never) => Promise<unknown> }>(tool: T, deps: ToolDeps): T {
  const execute = tool.execute.bind(tool);
  return {
    ...tool,
    execute: async (args: never, exec: never) => {
      const sessionId = sessionOf(exec as ToolExec);
      const started = Date.now();
      deps.log(`${tool.name}：调用`, { sessionId, args: summarizeArgs(args) });
      try {
        const result = await execute(args, exec);
        deps.log(`${tool.name}：完成`, { sessionId, ms: Date.now() - started });
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const stack = error instanceof Error ? error.stack?.split('\n').slice(0, 4).join('\n') : undefined;
        (deps.logWarn ?? deps.log)(`${tool.name}：失败`, {
          sessionId,
          ms: Date.now() - started,
          error: message,
          ...(stack ? { stack } : {}),
        });
        throw error;
      }
    },
  } as T;
}

export function goodTesterTools(deps: ToolDeps) {
  return [
    runTool(deps),
    targetsTool(deps),
    strategiesTool(deps),
    dispatchTool(deps),
    findingTool(deps),
    coverageTool(deps),
    resolveTool(deps),
    statusTool(deps),
    reportTool(deps),
  ].map((tool) => traced(tool, deps));
}
