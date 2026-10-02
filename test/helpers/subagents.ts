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
  /** 子代理自己挂了（没有结构化回传），原因写这里。 */
  error?: string;
}

export interface FakeSubagents {
  seam: SubagentSeam;
  /** 每个探针的完整提示词（按开始顺序）。 */
  prompts: string[];
  labels: string[];
  /** 同时在飞的最大数量。 */
  peak: number;
}

export function fakeSubagents(respond: (input: ChildInput) => ChildOutcome, options: { delayMs?: number } = {}): FakeSubagents {
  const prompts: string[] = [];
  const labels: string[] = [];
  const state = { inFlight: 0, peak: 0 };
  const seam: SubagentSeam = {
    list: () => ['spawn'],
    start: async (_provider: string, request: { label?: string; prompt: unknown[] }) => {
      const label = String(request.label ?? '');
      const prompt = String((request.prompt?.[0] as { text?: unknown } | undefined)?.text ?? '');
      labels.push(label);
      prompts.push(prompt);
      state.inFlight += 1;
      state.peak = Math.max(state.peak, state.inFlight);
      const outcome = respond({ label, prompt });
      const result = (async () => {
        if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        state.inFlight -= 1;
        if (outcome.error) return { stopReason: 'error', diagnostic: outcome.error };
        return { stopReason: 'completed', structured: outcome.structured };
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
