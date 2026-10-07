/**
 * `tester_report`：**交**。可复现 bug 列表 + 怀疑 + 方案 + 证据附录。
 *
 * 出报告这一步同时把 run 的阶段推到 `done`（`markReported`）——否则阶段条永远停在"并行分派"，
 * 而"过程要看得见"是这个产品的另一半。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { markReported, pushEvent } from '../persistence/mutations.js';
import { renderReport } from '../reporting/markdown.js';
import { requireRun, sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';

export function reportTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_report',
    description:
      '产出报告：可复现的问题（含复现命令与观察输出）、未验证的怀疑（分开列）、单测与端到端方案、过程留痕、证据附录。别人能照着复现、照着排查。',
    parameters: {},
    output: text,
    isConcurrencySafe: () => true,
    async execute(_args: unknown, exec: ToolExec) {
      const store = deps.storeFor(sessionOf(exec));
      await requireRun(store);
      return store.mutate((current) => {
        markReported(current);
        pushEvent(current, 'report', '生成了报告');
        return renderReport(current);
      });
    },
  });
}
