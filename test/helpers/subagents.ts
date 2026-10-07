/**
 * 假子代理提供方：分派测试与端到端测试共用。
 *
 * 它记录**每个探针拿到的提示词**、统计**同时在飞的数量**（peak），因为这两件事正是并行分派
 * 最容易被写错的地方：范围没传下去、并发没有上限、一个失败拖垮全部。
 */
import type { SubagentSeam } from '../../src/pro-tester/dispatch/seam.js';

export interface ChildInput {
  label: string;
  prompt: string;
}

export interface ChildOutcome {
  /** 结构化回传；给了它就算"按契约返回"。 */
  structured?: unknown;
  /** 子代理自己挂了，原因写这里（没有结构化回传时）。 */
  error?: string;
  /**
   * 自由**文本**输出：驱动把结构化结果当普通文本交回来时走的就是这条路
   * （真事故：契约 JSON 在文本里、`structured` 却是空的）。宿主应当从这段文本里把它捞回去。
   */
  text?: string;
  /** 结算原因；不给就按"有 structured 就是 completed、否则 error"推。 */
  stopReason?: string;
}

export interface FakeSubagents {
  seam: SubagentSeam;
  /** 每个探针的完整提示词（按开始顺序）。 */
  prompts: string[];
  labels: string[];
  /** 同时在飞的最大数量。 */
  peak: number;
}

/**
 * 一个够真的父代理。
 *
 * 真子代理驱动读它这几处：`options`（模型、委派深度）、`session`（委派深度、会话元数据）、
 * `ctx.agents.create`（建子代理）、`ctx`（作用域）。测试只需要"长得对"，所以给最小的一份——
 * 但**必须给**：父代理的空与不空正是那次"探针全挂了"的分界线。
 *
 * `status` 也是真 Agent 上的一项（`idle | running`）：面板的 `pro-tester/state` 原样读它，
 * 用来把动作按钮切成 loading。假的默认 `idle`（面板一打开不该是"主对话在忙"）。
 */
export function fakeParent(): { id: string; status: string; options: Record<string, unknown>; session: { header: { delegationDepth: number } }; ctx: { agents: { create: () => never } } } {
  return {
    id: 'agent_parent',
    status: 'idle',
    options: {},
    session: { header: { delegationDepth: 0 } },
    ctx: {
      agents: {
        create: () => {
          throw new Error('测试用的父代理不建子代理：子代理由假缝顶替');
        },
      },
    },
  };
}

/**
 * 假的也必须照真契约查一眼父代理：真驱动读 `parent.options`，**传 `undefined` 会在驱动里炸成
 * `Cannot read properties of undefined (reading 'options')`**。
 *
 * 这条断言就是那次故障的守卫：面板那条路当时传了 `undefined`，而假缝什么都不看，于是四个探针
 * 全挂却没有任何测试变红。假缝比真实现宽容，正是测试最危险的地方。
 */
function assertParent(request: { parent?: unknown }): void {
  const parent = request.parent as { options?: unknown; session?: unknown } | null | undefined;
  if (!parent || typeof parent !== 'object' || parent.options === undefined || parent.session === undefined) {
    throw new TypeError('子代理请求里没有可用的父代理：真驱动要读 parent.options（子代理的模型与委派深度都从父代理来）。');
  }
}

/**
 * 一副假子代理。
 *
 * `delayMs` 用来造"同时在飞"的窗口；但它**是墙钟**——机器忙的时候（并行跑十几个测试文件）第一个
 * 探针可能在第三个还没开始时就结束了，于是"peak === 3"会随机变红（真事故：冷启动第一次 `npm test`
 * 报 `peak 2 !== 3`）。要断言"同时在场"就用 `until`：每个子代理都会卡在那里，直到测试放行——
 * 那是**闸门**，不是竞速。
 */
export function fakeSubagents(
  respond: (input: ChildInput) => ChildOutcome,
  options: { delayMs?: number; until?: Promise<unknown> } = {},
): FakeSubagents {
  const prompts: string[] = [];
  const labels: string[] = [];
  const state = { inFlight: 0, peak: 0 };
  const seam: SubagentSeam = {
    list: () => ['spawn'],
    start: async (_provider: string, request: { label?: string; prompt: unknown[]; parent?: unknown }) => {
      assertParent(request);
      const label = String(request.label ?? '');
      const prompt = String((request.prompt?.[0] as { text?: unknown } | undefined)?.text ?? '');
      labels.push(label);
      prompts.push(prompt);
      state.inFlight += 1;
      state.peak = Math.max(state.peak, state.inFlight);
      const outcome = respond({ label, prompt });
      const result = (async () => {
        if (options.until) await options.until;
        if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        state.inFlight -= 1;
        // 真驱动的形状：结构化回传与自由文本是两条路（`output` 是内容块数组）。
        const stopReason = outcome.stopReason ?? (outcome.structured !== undefined ? 'completed' : 'error');
        return {
          stopReason,
          ...(outcome.structured !== undefined ? { structured: outcome.structured } : {}),
          ...(outcome.error ? { diagnostic: outcome.error } : {}),
          ...(outcome.text ? { output: [{ type: 'text', text: outcome.text }] } : {}),
        };
      })();
      return { id: `${label}-id`, result, dispose: async () => undefined };
    },
  };
  return {
    seam,
    prompts,
    labels,
    get peak() {
      return state.peak;
    },
  };
}

/**
 * 一个"标准探针"的产出：一条带证据的发现 + 一条没有证据的。
 *
 * 这样每一处用到它的测试都在验证同一个不变量：**等级由证据推**——第一条 verified，第二条 static。
 */
export function findingsPayload(label: string, where = 'src/a.ts:1'): unknown {
  return {
    summary: `${label} 跑完`,
    commandsRun: [{ command: `echo ${label}`, output: 'ok', exitCode: 0 }],
    findings: [
      { title: `${label}：这里少了一层判断`, kind: 'bug', severity: 'major', area: label, where, cause: '条件写反', repro: [`echo ${label}`], evidenceIndex: 0 },
      { title: `${label}：读代码觉得有问题`, kind: 'risk', severity: 'minor', area: label, cause: '没看懂' },
    ],
  };
}

/**
 * 复核任务的回传（照 `dispatch/check.ts` 的封闭契约）：`findingId` 从提示词里那段输出契约取
 * ——真子代理看到的就是同一段，所以这不是"替身比真实现宽容"，而是同一份输入。
 */
export function checkPayload(prompt: string, status = 'fixed'): unknown {
  return {
    findingId: /"findingId": "([^"]+)"/.exec(prompt)?.[1] ?? '',
    status,
    note: '按当时的命令重跑，现象不再出现',
    commandsRun: [{ command: 'echo ok', output: 'ok', exitCode: 0 }],
  };
}
