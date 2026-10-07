/**
 * `tester_status`：**看**。当前状态 + 下一步该做什么。
 *
 * 每次都强制重读盘（`load(true)`）：分派是后台跑的，进程内缓存的 run 可能落后于面板看到的事实，
 * 而这个工具存在的意义就是"现在到底怎么样了"。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { renderStatus } from '../reporting/status.js';
import { sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';

export function statusTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_status',
    description: '看这次测试的当前状态：处在哪个阶段、探针跑到哪、有多少条已验证/仅静态、下一步该做什么。',
    parameters: {},
    output: text,
    isConcurrencySafe: () => true,
    async execute(_args: unknown, exec: ToolExec) {
      const store = deps.storeFor(sessionOf(exec));
      await store.load(true);
      return renderStatus(store.current());
    },
  });
}
