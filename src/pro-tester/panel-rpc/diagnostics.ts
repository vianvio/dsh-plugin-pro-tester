/**
 * 「诊断」端点：把宿主 + 客户端两半的日志合成一份人读报告（`utils/diag.ts` 的**读侧**）。
 *
 * 从前 `formatReport` / `DiagLog.adopt` / `consumerId` 三个导出件全仓零调用：环形缓冲只在进程内存里、
 * 面板没有取它的端点，出事时连那个 id 都拿不出来（真发现 f_5ffa2324）。这里补上读侧：
 *
 * * 面板把客户端那份日志推上来 → `adopt` 去重合并进宿主日志；
 * * 取回合并后的报告 → 面板复制/导出（宿主半没上线时，id 来自客户端自己生成的 `consumerId`）。
 *
 * 单独一个文件：`handlers.ts` 顶着 260 行预算，这条读侧逻辑拆出来两边都清爽。
 */
import type { HandlerDeps } from './handlers.js';
import type { PanelBody } from './panel-deps.js';

export async function handleDiagnostics(body: PanelBody, deps: HandlerDeps): Promise<unknown> {
  if (!deps.diagnostics) throw new Error('这台宿主没有接上诊断能力（插件版本对不上）。');
  const consumer = typeof body.consumerId === 'string' ? body.consumerId : null;
  if (Array.isArray(body.entries)) deps.diagnostics.adopt(body.entries, typeof body.source === 'string' ? body.source : 'client');
  return { report: deps.diagnostics.report(consumer), consumerId: deps.diagnostics.consumerId() };
}
