/**
 * `tester_report`：**交**。把整份报告**写进文件**，回执里只给路径与量级。
 *
 * 为什么不再把报告正文当返回值（用户拍的口径，也是真事故）：模型拿到的每一段都是上下文，而一份 run 的
 * 报告落盘约 82KB、渲染出来三万多个 token——"所有诊断出的问题"原样进对话，一次就把上下文吃干、
 * 后面的对话被截断。报告是**持久化的交付物**（`<范围根>/.pro-tester/reports/<run id>.md`，判据见
 * `domain/report-file.ts`），进对话的只该是路径：要细节时读文件，交回用户时引用路径。
 *
 * **编排不在这里**：写盘 → 记落点/阶段/时间 → 按内容再渲染一次，只有一份实现
 * （`dispatch/deliver-report.ts` 的 `deliverReport`）——面板「复制报告」走的是同一个函数。
 * 从前两处各写一遍换来的分叉（抬头时间取两次、阶段推了却留不了痕）见那个文件头部。
 *
 * 写不成就是没落盘：写文件或写 run 失败都如实抛（同 `tester_finding` 那条纪律）——回一句
 * "报告已生成"而盘上没有文件，等于让模型与用户都以为结论已经交付。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { deliverReport } from '../dispatch/deliver-report.js';
import { formatReportReceipt } from '../reporting/receipt.js';
import { cwdOf, requireRun, sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';

export function reportTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_report',
    description:
      '出报告（这一步同时把阶段推到完成）。**整份报告落进 `路径`，返回值只有一段回执**（路径 + 大小 + 分区计数 + 未执行的方向）——要某条发现的复现/根因/证据就 read 那个文件；交回给用户的结论里引用路径，别把报告正文贴进对话（一份报告三万多个 token，会直接把上下文截断）。',
    parameters: {},
    output: text,
    isConcurrencySafe: () => true,
    async execute(_args: unknown, exec: ToolExec) {
      const store = deps.storeFor(sessionOf(exec));
      await requireRun(store);
      const delivery = await deliverReport({
        store,
        file: deps.reportFile,
        cwd: cwdOf(exec, undefined, deps.sessionCwd).cwd,
        // 工具这条路是"把报告交给模型"：阶段推到完成，时间线里也留下那一笔（两者必须成对）。
        advancePhase: true,
        log: (message, data) => deps.log(message, { ...data, sessionId: sessionOf(exec) }),
      });
      return formatReportReceipt(store.current()!, delivery);
    },
  });
}
