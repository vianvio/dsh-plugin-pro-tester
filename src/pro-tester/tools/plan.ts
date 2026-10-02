/**
 * `tester_plan`：**方案**。单测与端到端各若干条，每条都要能照着写出来。
 *
 * 这一条直接对应"这个插件要交付什么"：不是"建议加一些测试"，而是"测哪条真实路径、
 * 造什么输入、断言什么"。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { pushEvent } from '../persistence/mutations.js';
import { nextActions } from '../reporting/status.js';
import { requireRun, text, type ToolDeps } from './shared.js';

export function planTool(deps: ToolDeps) {
  const { store } = deps;
  return defineTool({
    name: 'tester_plan',
    description:
      '记录测试方案（单测与端到端）。每一条都要能照着写出来：测哪条真实路径、造什么输入、断言什么。',
    parameters: {
      unit: { type: 'array', items: { type: 'string' }, description: '单元测试各条（追加）。' },
      e2e: { type: 'array', items: { type: 'string' }, description: '端到端各条（追加）。' },
      replace: { type: 'boolean', description: '整份替换而不是追加。' },
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args) {
      await requireRun(store);
      return store.mutate((current) => {
        if (args.replace) current.plan = { unit: [], e2e: [] };
        for (const item of args.unit ?? []) if (item.trim()) current.plan.unit.push(item.trim());
        for (const item of args.e2e ?? []) if (item.trim()) current.plan.e2e.push(item.trim());
        pushEvent(current, 'report', `测试方案更新：单测 ${current.plan.unit.length} 条 / 端到端 ${current.plan.e2e.length} 条`);
        return JSON.stringify({ unit: current.plan.unit.length, e2e: current.plan.e2e.length, next: nextActions(current) }, null, 2);
      });
    },
  });
}
