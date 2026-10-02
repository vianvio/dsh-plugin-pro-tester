/**
 * 并行分派：一次调用把 N 个探针同时放出去。
 *
 * ## 为什么是"后台跑 + 面板跟踪"，而不是一个长工具调用
 *
 * 一个探针要读代码、跑命令、可能跑几分钟。若 `tester_dispatch` 就那样 await 到底：
 * 工具调用会顶到超时、模型那一轮被卡住、用户看不到任何中间状态——而"看不到中间状态"正是
 * 用户要这个面板的原因。所以分派**立刻返回**，每个任务的状态与回收进来的证据实时写进 run，
 * 面板（与 `tester_status`）负责跟踪。真需要等的时候（小批量、想直接拿结论）可以传 `wait: true`。
 *
 * ## 并发与失败
 *
 * * 并发默认 4，上限 8：再多没有意义（每个子代理自己也在跑命令），而且会把宿主的调度压垮。
 * * 一个子代理失败**不影响**其它：任务标 `failed` 并写下原因，其余照常回收。这是"并行"的实际含义。
 * * 取消：`exec.signal` 断掉时，所有在飞的子代理一起 dispose（`run.dispose()` 会取消它剩下的工作）。
 */
import type { Run, Task } from './model.js';
import { EVIDENCE_DISCIPLINE, CHILD_OUTPUT_SCHEMA, childPrompt } from './method.js';
import { recordEvidence, recordFinding, settleTask, startTask, pushEvent } from './store.js';
import { describeScope } from './model.js';
import { describeTargets } from './targets.js';

/** run 里带 targets 时，统一从这里取那句范围描述（分派与报告用同一份）。 */
export function describeScopeOfRun(run: Run): string {
  return run.scope.targets?.length ? describeTargets(run.scope.targets) : '';
}
import { FINDING_KINDS, SEVERITIES, type FindingKind, type Severity } from './model.js';

/** 子代理运行时（`ctx.subagents`）里我们用得到的那一小块。刻意不 import 它的类型：
 *  这个插件在"没有 subagents 服务"的部署里也要能装上，读不到时降级成单机顺序执行并**明说**。 */
export interface SubagentSeam {
  list(): string[];
  start(name: string, request: {
    label?: string;
    prompt: unknown[];
    parent: unknown;
    signal: AbortSignal;
    outputSchema?: unknown;
    agentOptions?: unknown;
  }): Promise<{
    id: { toString(): string } | string;
    result: Promise<{ output?: unknown; structured?: unknown; diagnostic?: string; stopReason?: string }>;
    dispose(): Promise<void>;
  }>;
}

export interface DispatchTaskInput {
  label: string;
  area: string;
  prompt: string;
}

export interface DispatchDeps {
  run: Run;
  /** 提交记录展开出来的范围描述（`describeTargets`）。 */
  targets?: string;
  subagents: SubagentSeam | undefined;
  parent: unknown;
  signal: AbortSignal;
  /** 每次 run 有变化时落盘（分派是后台的，面板要能实时看到）。 */
  persist: () => Promise<void>;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

export interface DispatchResult {
  started: { taskId: string; label: string; area: string }[];
  /** 立刻返回时是空数组；`wait: true` 时是每个任务的结局。 */
  settled: { taskId: string; state: Task['state']; findingIds: string[]; summary?: string; error?: string }[];
  provider: string;
  concurrency: number;
  unavailable?: string;
}

const MAX_CONCURRENCY = 8;

function pickProvider(seam: SubagentSeam, requested?: string): { provider?: string; unavailable?: string } {
  const names = seam.list();
  if (requested) {
    return names.includes(requested) ? { provider: requested } : { unavailable: `这台宿主上没有名为 \`${requested}\` 的子代理提供方（有：${names.join(', ') || '无'}）。` };
  }
  // 默认 `spawn`：探针要的是**干净的上下文**——把整段对话继承给它，只会让它带着父会话的结论去"验证"。
  for (const candidate of ['spawn', 'fork']) if (names.includes(candidate)) return { provider: candidate };
  return { unavailable: `这台宿主没有注册任何子代理提供方（有：${names.join(', ') || '无'}），无法并行分派。` };
}

/** 把子代理回的结构化结果并进 run。**证据优先**：先收证据，再把发现指过去。 */
export function absorbChildResult(run: Run, task: Task, structured: unknown): { findingIds: string[]; summary?: string } {
  const payload = (structured ?? {}) as {
    summary?: unknown;
    commandsRun?: unknown;
    findings?: unknown;
  };
  const summary = typeof payload.summary === 'string' ? payload.summary.slice(0, 400) : undefined;
  const commands = Array.isArray(payload.commandsRun) ? payload.commandsRun : [];

  const evidenceIds: string[] = [];
  for (const entry of commands) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { command?: unknown; output?: unknown; exitCode?: unknown };
    const command = typeof record.command === 'string' ? record.command.trim() : '';
    const output = typeof record.output === 'string' ? record.output : '';
    if (!command && !output) continue;
    const evidence = recordEvidence(run, {
      command,
      output,
      ...(typeof record.exitCode === 'number' ? { exitCode: record.exitCode } : {}),
      source: task.id,
    });
    evidenceIds.push(evidence.id);
    task.evidenceIds.push(evidence.id);
  }
  task.commandsRun = commands.length;

  const findings = Array.isArray(payload.findings) ? payload.findings : [];
  const findingIds: string[] = [];
  for (const entry of findings) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const kind = FINDING_KINDS.includes(record.kind as FindingKind) ? (record.kind as FindingKind) : 'risk';
    const severity = SEVERITIES.includes(record.severity as Severity) ? (record.severity as Severity) : 'minor';
    const index = typeof record.evidenceIndex === 'number' ? record.evidenceIndex : -1;
    const own = index >= 0 && index < evidenceIds.length ? [evidenceIds[index]!] : [];
    // 子代理没指证据、或指了一条不存在的：**不给它记成已验证**——`recordFinding` 会因为
    // evidenceIds 为空而落到 `static`。这是这套东西的关键一步：等级不能被"声称"抬上去。
    const observed = typeof record.observed === 'string' ? record.observed : undefined;
    try {
      const { finding } = recordFinding(run, {
        title: typeof record.title === 'string' ? record.title : '',
        kind,
        severity,
        area: typeof record.area === 'string' ? record.area : task.area,
        ...(typeof record.where === 'string' ? { where: record.where } : {}),
        repro: Array.isArray(record.repro) ? record.repro.filter((step): step is string => typeof step === 'string') : [],
        ...(typeof record.expected === 'string' ? { expected: record.expected } : {}),
        ...(observed ? { observed } : {}),
        cause: typeof record.cause === 'string' ? record.cause : '',
        ...(typeof record.fix === 'string' ? { fix: record.fix } : {}),
        ...(typeof record.test === 'string' ? { test: record.test } : {}),
        evidenceIds: own,
        source: task.id,
      });
      if (!findingIds.includes(finding.id)) findingIds.push(finding.id);
      if (!task.findingIds.includes(finding.id)) task.findingIds.push(finding.id);
    } catch {
      // 一条不合规的发现不该毁掉整个任务：它的其它发现照收，这一条留痕。
      pushEvent(run, 'note', `子代理 ${task.label} 报了一条无法归档的发现（缺标题或根因）`, { task: task.id });
    }
  }
  return { findingIds, ...(summary ? { summary } : {}) };
}

/** 一条任务的执行：开子代理 → 等它回来 → 收结果 → 落状态。任何异常都变成任务的 `error`。 */
async function runOne(deps: DispatchDeps, task: Task, provider: string): Promise<void> {
  const { run, subagents } = deps;
  if (!subagents) return;
  task.state = 'running';
  await deps.persist();
  let child: Awaited<ReturnType<SubagentSeam['start']>> | undefined;
  try {
    child = await subagents.start(provider, {
      label: `${run.title} · ${task.label}`.slice(0, 80),
      prompt: [{ type: 'text', text: task.prompt }],
      parent: deps.parent,
      signal: deps.signal,
      outputSchema: CHILD_OUTPUT_SCHEMA,
    });
    const result = await child.result;
    const structured = result.structured;
    if (structured) {
      const absorbed = absorbChildResult(run, task, structured);
      settleTask(run, task, { state: 'ok', ...absorbed });
    } else {
      // 没有结构化回传（子代理挂了、或没按契约回）：把它的自由文本留成一句摘要，状态记 `failed`。
      const text = extractText(result.output);
      settleTask(run, task, {
        state: 'failed',
        error: result.diagnostic ?? `子代理未按契约返回结构化结果（stopReason=${result.stopReason ?? 'unknown'}）`,
        ...(text ? { summary: text.slice(0, 400) } : {}),
      });
    }
  } catch (error) {
    settleTask(run, task, { state: deps.signal.aborted ? 'aborted' : 'failed', error: error instanceof Error ? error.message : String(error) });
  } finally {
    try {
      await child?.dispose();
    } catch {
      // dispose 失败没有补救动作：子代理已经不在我们的控制范围内。
    }
    const settled = task.state as Task['state'];
    pushEvent(run, 'verify', `任务「${task.label}」${settled === 'ok' ? '完成' : '结束'}：${task.findingIds.length} 条发现 / ${task.commandsRun} 条命令`, {
      task: task.id,
      state: settled,
    });
    await deps.persist();
  }
}

function extractText(output: unknown): string {
  if (!Array.isArray(output)) return '';
  return output
    .map((block) => (block && typeof block === 'object' && (block as { type?: string }).type === 'text' ? String((block as { text?: unknown }).text ?? '') : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

/**
 * 分派一批任务。`wait: true` 时等到全部结束（小批量用），否则立刻返回 taskId 清单。
 */
export async function dispatch(deps: DispatchDeps, input: { tasks: DispatchTaskInput[]; provider?: string; concurrency?: number; wait?: boolean }): Promise<DispatchResult> {
  const { run, subagents } = deps;
  if (!subagents) {
    return {
      started: [],
      settled: [],
      provider: '',
      concurrency: 0,
      unavailable: '这台宿主没有 `subagents` 服务（DSH 没装上子代理提供方），无法并行分派。请改用单机顺序验证，或装好提供方再试。',
    };
  }
  const { provider, unavailable } = pickProvider(subagents, input.provider);
  if (!provider) return { started: [], settled: [], provider: '', concurrency: 0, ...(unavailable ? { unavailable } : {}) };
  if (!input.tasks.length) return { started: [], settled: [], provider, concurrency: 0 };

  const concurrency = Math.max(1, Math.min(input.concurrency ?? 4, MAX_CONCURRENCY));
  const created: Task[] = input.tasks.map((task) => {
    const full = childPrompt({
      runTitle: run.title,
      scope: run.scope.paths.join(', ') || run.scope.repo || describeScope(run.scope),
      taskLabel: task.label,
      taskArea: task.area,
      taskPrompt: task.prompt,
      ...(run.scope.repo ? { repo: run.scope.repo } : {}),
      // 提交记录那条路：范围必须传到子代理手上，否则它会自己另挑一处测，报告就与提交记录脱钩了。
      ...(deps.targets ?? describeScopeOfRun(run) ? { targets: deps.targets ?? describeScopeOfRun(run) } : {}),
    });
    return startTask(run, { label: task.label, area: task.area, prompt: full, provider });
  });
  run.phase = 'dispatch';
  pushEvent(run, 'dispatch', `并行分派 ${created.length} 个探针（provider=${provider}，并发 ${concurrency}）`, {
    tasks: created.map((task) => task.label),
  });
  await deps.persist();

  // 一个简单的信号量池：`pending` 里的任务谁先空出来谁先上。
  const queue = [...created];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const task = queue.shift();
      if (!task) return;
      await runOne(deps, task, provider);
    }
  });
  const all = Promise.all(workers).then(() => undefined);
  if (!input.wait) {
    // 后台跑：宿主进程活着就继续；失败已经在 runOne 里落成任务状态。
    void all;
    return {
      started: created.map((task) => ({ taskId: task.id, label: task.label, area: task.area })),
      settled: [],
      provider,
      concurrency,
    };
  }
  await all;
  return {
    started: created.map((task) => ({ taskId: task.id, label: task.label, area: task.area })),
    settled: created.map((task) => ({
      taskId: task.id,
      state: task.state,
      findingIds: task.findingIds,
      ...(task.summary ? { summary: task.summary } : {}),
      ...(task.error ? { error: task.error } : {}),
    })),
    provider,
    concurrency,
  };
}

/** 面板/状态里的"这台宿主能不能并行"——与 dispatch 的判据同一份。 */
export function parallelism(subagents: SubagentSeam | undefined): { available: boolean; providers: string[]; reason?: string } {
  if (!subagents) return { available: false, providers: [], reason: '宿主没有 subagents 服务' };
  const providers = subagents.list();
  const picked = pickProvider(subagents);
  return picked.provider
    ? { available: true, providers }
    : { available: false, providers, reason: picked.unavailable ?? '没有可用的子代理提供方' };
}

export { EVIDENCE_DISCIPLINE };
