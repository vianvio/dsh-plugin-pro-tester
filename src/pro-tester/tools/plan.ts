/**
 * `tester_plan`：**方案**。单测与端到端各若干条，**每条是一段真能跑的测试用例代码**。
 *
 * 为什么收代码而不是一句描述：真反馈——"端到端测试方案应该是具体的测试用例代码，并且可交互执行的，
 * 而不是现在这样只是文字描述"。所以每一条都必须带 `code`：没有代码的条目在这里直接**拒收**
 * （比收下一句"建议加个测试"强——那种句子既跑不了，也没法验收）。
 *
 * 收下来的代码是**整体方案**（这批发现推出来的），面板的「方案」页签**暂时收起**（只留 TODO 占位），
 * 报告里照旧出。**逐条能跑的是发现上的用例**（`tester_finding` 的 `case`，执行面在 `dispatch/run-case.ts`）：
 * 那才是"用真实的用例证明问题确实存在"的落点。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { planItemId, pushEvent } from '../persistence/mutations.js';
import { nextActions } from '../reporting/status.js';
import { requireRun, sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';
import type { PlanKind } from '../domain/plan.js';
import type { PlanItem } from '../domain/types.js';
import { CASE_FIELD_DOC } from '../dispatch/schema.js';

// 注意：DSH 的参数 DSL **不支持 items 里的 `required`**（`tester_dispatch` 的 tasks 也因此没写），
// 所以"必须带代码"这条由下面的 execute 校验——错误信息里直接告诉模型缺什么，比 schema 更清楚。
const PLAN_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', description: '一句话：这条测哪条真实路径。' },
    // 与 `tester_finding` 的 case、探针的 JSON Schema 同源（`CASE_FIELD_DOC`）：同一件事的说明只有一份。
    code: { type: 'string', description: CASE_FIELD_DOC.code },
    target: { type: 'string', description: CASE_FIELD_DOC.target },
    command: { type: 'string', description: CASE_FIELD_DOC.command },
  },
} as const;

export function planTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_plan',
    description:
      '记录整体测试方案（单测与端到端）。**每一条都必须是一段可执行的测试用例代码**（含断言）——不是描述、不是"建议加个测试"。逐条能点「跑用例」的是**发现**（tester_finding 的 case）；这份方案是一批发现推出来的整体交付，报告里照旧出。',
    parameters: {
      unit: { type: 'array', items: PLAN_ITEM_SCHEMA, description: '单测各条（追加）。必须带可执行代码。' },
      e2e: { type: 'array', items: PLAN_ITEM_SCHEMA, description: '端到端各条（追加）。必须带可执行代码（真链路 / 真输入 / 真断言）。' },
      replace: { type: 'boolean', description: '整份替换而不是追加。' },
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec: ToolExec) {
      const store = deps.storeFor(sessionOf(exec));
      await requireRun(store);
      return store.mutate((current) => {
        if (args.replace) current.plan = { unit: [], e2e: [] };
        const added: Record<PlanKind, PlanItem[]> = { unit: [], e2e: [] };
        const bucket = (kind: PlanKind): PlanItem[] => (kind === 'unit' ? current.plan.unit : current.plan.e2e);
        for (const kind of ['unit', 'e2e'] as const) {
          for (const raw of args[kind] ?? []) {
            const title = String(raw.title ?? '').trim();
            const code = String(raw.code ?? '').trim();
            const label = title || '(没写标题)';
            if (!title) throw new Error('方案里每一条都要有 title（这条测什么）。');
            // 文案不许承诺"在哪儿一键跑"：方案条目**没有**执行入口（跑用例的入口在「发现」页签的每条发现上）。
            // 从前这句写着"能在「方案」页签里一键跑"，而那个页签早就收起了——模型照着它写，用户找不到那个按钮（真发现）。
            if (!code) throw new Error(`方案「${label}」没有可执行的测试用例代码。方案不是描述——把用例写出来（含断言），它要能写进仓库、能真跑起来。`);
            const item: PlanItem = {
              id: planItemId(),
              title,
              code,
              ...(raw.target?.trim() ? { target: raw.target.trim() } : {}),
              ...(raw.command?.trim() ? { command: raw.command.trim() } : {}),
            };
            added[kind].push(item);
            bucket(kind).push(item);
          }
        }
        pushEvent(current, 'report', `测试方案更新：单测 +${added.unit.length} / 端到端 +${added.e2e.length}（现在共 ${current.plan.unit.length} / ${current.plan.e2e.length} 条，都带可执行代码）`);
        return JSON.stringify(
          {
            unit: current.plan.unit.length,
            e2e: current.plan.e2e.length,
            added: [...added.unit, ...added.e2e].map((item) => ({ id: item.id, title: item.title })),
            next: nextActions(current),
          },
          null,
          2,
        );
      });
    },
  });
}
