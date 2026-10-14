/**
 * `tester_resolve`：**把每条问题的归宿写回清单**（修掉 / 不修 / 需人工确认）。
 *
 * ## 为什么必须有它（用户口径，2026-10-14）
 *
 * > "要么修复，要么将不修复或者需要人工确认的问题**回写到问题列表中**……保证任务不会执行到一半就中断。"
 *
 * 在那之前，"清单里的结论"只有两条来路：**复核**（派子代理去看还在不在）与**面板按钮**——模型自己
 * 没有任何办法说"这条我们决定不修，理由是 X"。于是修复跑到一半时，清单上剩的那些条目既没修也没结论，
 * 看起来就是"没做完"，而模型已经认为自己做完了（它把判断写在回复里，回复不进清单）。
 *
 * 有了这个工具，监督（`domain/fix-loop.ts`）才有终止条件：**每条都有归宿 = 可以收尾**。
 *
 * ## 纪律
 *
 * * **不修 / 需人工确认必须带理由**：没有理由的"不修"就是把问题扔掉（下一次谁也不知道为什么）；
 * * **只认清单里有的发现**：写回一条不存在的 id 会被拒（拼错一个字母就悄悄丢掉一条问题，比报错糟得多）；
 * * **复核结论仍归复核**：这个工具只写 `fixed` / `wontfix` / `manual` 三种归宿，且**不动**复核出来的
 *   `unfixed` / `unclear` / `obsolete`（那是复核者的判断，不该被修复者覆盖）。
 */
import { FIX_OUTCOMES } from '../domain/types.js';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { requireRun, sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';
import { pushEvent } from '../persistence/mutations.js';
import type { CheckStatus } from '../domain/types.js';

interface OutcomeInput {
  id?: string;
  status?: string;
  note?: string;
}

const LABEL: Record<string, string> = { fixed: '已修复', wontfix: '不修', manual: '需人工确认' };

/** 入参的字符串收口（模型可能给 null / 数字；这里只认非空字符串）。 */
const str = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

/** 一条归宿的形状（items 里有对象时要显式给 type: 'object'）。 */
const OUTCOME_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', description: '发现 id（清单里的 f_xxxx）。' },
    status: { type: 'string', enum: FIX_OUTCOMES, description: 'fixed=修掉了；wontfix=决定不修；manual=需人工确认。' },
    note: { type: 'string', description: '理由（wontfix/manual 必填）：为什么不该修 / 要人做什么决定、看哪一行。' },
  },
} as const;

export function resolveTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_resolve',
    description:
      '把清单里每条问题的**归宿**写回（修掉 / 不修（带理由）/ 需人工确认（写清要人做什么））。' +
      '修复过程中每条都要有归宿，否则「开始修复」的监督会一直催；写回之后它就出现在面板的清单状态里。',
    parameters: {
      outcomes: { type: 'array', items: OUTCOME_SCHEMA, description: '逐条的归宿；一条一条写。', required: true },
    },
    output: text,
    execute: async (args: { outcomes?: OutcomeInput[] }, exec: ToolExec) => {
      const store = deps.storeFor(sessionOf(exec));
      const run = await requireRun(store);
      const items = Array.isArray(args.outcomes) ? args.outcomes : [];
      if (!items.length) throw new Error('没有给 outcomes：至少写一条（这条工具一次可以写多条）。');

      const known = new Map(run.findings.map((finding) => [finding.id, finding]));
      const written: { id: string; status: CheckStatus; note?: string }[] = [];
      for (const item of items) {
        const id = str(item.id);
        if (!id) throw new Error('有一条没给 id：写回要指名是哪条发现。');
        const finding = known.get(id);
        if (!finding) throw new Error(`清单里没有这条发现：${id}（清单里的 id 形如 f_xxxxxxxx；写错一个字母就会把一条问题悄悄丢掉，所以这里直接拒）。`);
        const status = str(item.status) as CheckStatus | undefined;
        if (!status || !(FIX_OUTCOMES as readonly string[]).includes(status)) {
          throw new Error(`归宿只能是 ${FIX_OUTCOMES.join(' / ')}，收到的是 ${JSON.stringify(item.status)}。`);
        }
        const note = str(item.note);
        if (status !== 'fixed' && !note) throw new Error(`「${LABEL[status]}」必须写理由（note）：${id}。没有理由的结论等于把这条问题扔掉。`);
        written.push({ id, status, ...(note ? { note } : {}) });
      }

      await store.mutate((current) => {
        current.checklist ??= {};
        current.checklist.results ??= {};
        for (const item of written) {
          current.checklist.results[item.id] = {
            status: item.status,
            at: Date.now(),
            ...(item.note ? { note: item.note } : {}),
          };
        }
        const tail = written.map((item) => `${item.id}=${LABEL[item.status]}`).join('、');
        pushEvent(current, 'note', `模型写回归宿：${tail}`, { count: written.length });
      });

      deps.log('tester_resolve 写回归宿', { count: written.length, sessionId: sessionOf(exec) });
      return JSON.stringify({
        written: written.map((item) => ({ id: item.id, status: item.status })),
        hint: '写回完成。清单里还有未归宿的条目的话，继续处理；全部有归宿时这一轮就可以收尾了。',
      });
    },
  });
}
