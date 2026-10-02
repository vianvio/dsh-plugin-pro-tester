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
 * * 一个子代理失败**不影响**其它：任务标 `failed` 并写下原因，其余照常回收。这是"并行"的实际含义。
 * * 取消：`exec.signal` 断掉时，所有在飞的子代理一起 dispose（`run.dispose()` 会取消它剩下的工作）。
 */
import { describeScope, describeTargets } from '../domain/run.js';
import { STRATEGY_IDS } from '../domain/strategy.js';
import { collectFacts, renderFacts } from '../analysis/collect.js';
import { strategyById } from '../analysis/registry.js';
import { scopesOfRun } from '../analysis/scope.js';
import { pushEvent, recordEvidence, settleTask, startTask } from '../persistence/mutations.js';
import { absorbCheckResult, absorbChildResult, extractText } from './absorb.js';
import { buildCheckTasks, CHECK_OUTPUT_SCHEMA } from './check.js';
import { CHILD_OUTPUT_SCHEMA, childPrompt } from './prompt.js';
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY, pickProvider } from './provider.js';
import type { Fact } from '../analysis/types.js';
import type { Run, Task } from '../domain/types.js';
import type { DispatchDeps, DispatchResult, DispatchTaskInput } from './seam.js';

/** run 里带 targets 时，统一从这里取那句范围描述（分派与报告用同一份）。 */
export function scopeTargetsText(run: Run): string {
  return run.scope.targets?.length ? describeTargets(run.scope.targets) : '';
}

/** 一条任务的执行：开子代理 → 等它回来 → 收结果 → 落状态。任何异常都变成任务的 `error`。 */
async function runOne(deps: DispatchDeps, task: Task, provider: string): Promise<void> {
  const { run, subagents } = deps;
  if (!subagents) return;
  task.state = 'running';
  await deps.persist();
  let child: Awaited<ReturnType<NonNullable<DispatchDeps['subagents']>['start']>> | undefined;
  try {
    // 复核任务走封闭契约（没有 findings 字段）；探针走发现契约。
    child = await subagents.start(provider, {
      label: `${run.title} · ${task.label}`.slice(0, 80),
      prompt: [{ type: 'text', text: task.prompt }],
      parent: deps.parent,
      signal: deps.signal,
      outputSchema: task.checkOf ? CHECK_OUTPUT_SCHEMA : CHILD_OUTPUT_SCHEMA,
    });
    const result = await child.result;
    const structured = result.structured;
    if (structured) {
      const absorbed = task.checkOf ? absorbCheckResult(run, task, structured) : absorbChildResult(run, task, structured);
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

/**
 * 分派一批任务。`wait: true` 时等到全部结束（小批量用），否则立刻返回 taskId 清单。
 *
 * **按分析策略分派**（这是这套东西的主入口）：任务带 `strategy`、或调用方直接给 `strategies`
 * 列表时，宿主先跑这个方向的**事实工具**（行数、依赖边、重复映射、测试清单……）并归档成证据，
 * 再把"策略 skill + 客观事实"一起交给探针。事实是参考信息，结论仍由探针按证据纪律给出——
 * 静态分析照不出来的部分（业务触发放错层、两条判据已经分叉），正是模型要补的。
 */
export async function dispatch(
  deps: DispatchDeps,
  input: { tasks?: DispatchTaskInput[]; strategies?: string[]; checks?: string[]; provider?: string; concurrency?: number; wait?: boolean },
): Promise<DispatchResult> {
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

  // 方向是**覆盖面**，不是选项：默认把全部方向放出去。收窄有三条来源，优先级从高到低：
  // 本次调用显式给的 strategies → run 里存的意图（面板多选 / tester_run）→ 全部方向。
  // 收窄会在报告里留下"未跑的方向"——缺了哪一块必须看得见，而不是悄悄没有。
  const intent = (run.scope.strategies ?? []).filter((id) => strategyById(id));
  const requestedStrategies = input.strategies?.length ? input.strategies : input.tasks?.length || input.checks?.length ? [] : intent.length ? intent : [...STRATEGY_IDS];
  const tasks: DispatchTaskInput[] = [...(input.tasks ?? [])];
  // 复核任务：与探针同一口并发池、同一套失败隔离，只是契约不同（见 dispatch/check.ts）。
  const checkBuild = buildCheckTasks(run, input.checks ?? []);
  tasks.push(...checkBuild.tasks);
  const unknownStrategies: string[] = [];
  for (const id of requestedStrategies) {
    const strategy = strategyById(id);
    if (!strategy) {
      unknownStrategies.push(id);
      continue;
    }
    tasks.push({
      label: strategy.label,
      area: describeScope(run.scope).slice(0, 80),
      prompt: strategy.facts.length
        ? '按你的策略审这个范围：先读宿主给的事实，再决定要不要补跑命令。每条发现都要有命令与输出。'
        : '按你的策略审这个范围：这次没有现成事实，事实要你自己跑出来。每条发现都要有命令与输出。',
      strategy: strategy.id,
      strategyLabel: strategy.label,
    });
  }
  for (const task of tasks) if (task.strategy && !strategyById(task.strategy)) unknownStrategies.push(task.strategy);
  if (unknownStrategies.length) pushEvent(run, 'note', `没有登记这些分析策略：${[...new Set(unknownStrategies)].join('、')}`, { unknown: [...new Set(unknownStrategies)] });
  if (checkBuild.unknown.length) pushEvent(run, 'note', `要复核的发现找不到：${checkBuild.unknown.join('、')}`, { unknown: checkBuild.unknown });
  if (!tasks.length) {
    return { started: [], settled: [], provider, concurrency: 0, ...(unknownStrategies.length ? { unknownStrategies } : {}), ...(checkBuild.unknown.length ? { unknownChecks: checkBuild.unknown } : {}) };
  }

  const concurrency = Math.max(1, Math.min(input.concurrency ?? DEFAULT_CONCURRENCY, MAX_CONCURRENCY));
  // 提交记录那条路：范围必须传到子代理手上，否则它会自己另挑一处测，报告就与提交记录脱钩了。
  const targets = deps.targets ?? scopeTargetsText(run);
  const scopes = scopesOfRun(run);
  /** 同一方向的事实只采集一次，多个探针共用（事实是客观的，跑第二遍不会变）。 */
  const factsOf = new Map<string, { facts: Fact[]; evidenceIds: string[] }>();
  const created: Task[] = [];

  for (const task of tasks) {
    const strategy = task.strategy ? strategyById(task.strategy) : undefined;
    let factsText = '';
    let factEvidenceIds: string[] = [];
    if (strategy) {
      let collected = factsOf.get(strategy.id);
      if (!collected) {
        const { facts, failed } = await collectFacts(strategy, scopes);
        const evidenceIds = facts.map(
          (fact) =>
            recordEvidence(run, {
              command: fact.command,
              output: fact.output,
              ...(fact.exitCode === undefined ? {} : { exitCode: fact.exitCode }),
              source: `facts:${strategy.id}`,
            }).id,
        );
        collected = { facts, evidenceIds };
        factsOf.set(strategy.id, collected);
        pushEvent(run, 'dispatch', `策略「${strategy.label}」采集了 ${facts.length} 条事实${failed.length ? `（${failed.map((item) => item.provider).join('、')} 采集失败，已如实记录）` : ''}`, {
          strategy: strategy.id,
          facts: facts.length,
          evidence: evidenceIds.length,
        });
        await deps.persist();
      }
      factsText = renderFacts(collected.facts);
      factEvidenceIds = collected.evidenceIds;
    }
    const full = childPrompt({
      runTitle: run.title,
      scope: run.scope.paths.join(', ') || run.scope.repo || describeScope(run.scope),
      taskLabel: task.label,
      taskArea: task.area,
      taskPrompt: task.prompt,
      ...(run.scope.repo ? { repo: run.scope.repo } : {}),
      ...(targets ? { targets } : {}),
      ...(run.scope.claim ? { claim: run.scope.claim } : {}),
      ...(strategy ? { strategy: { label: strategy.label, skill: strategy.skill } } : {}),
      ...(factsText ? { facts: factsText } : {}),
    });
    const createdTask = startTask(run, {
      label: task.label,
      area: task.area,
      prompt: full,
      provider,
      ...(strategy ? { strategy: strategy.id, strategyLabel: strategy.label } : task.strategyLabel ? { strategyLabel: task.strategyLabel } : {}),
      ...(task.checkOf ? { checkOf: task.checkOf } : {}),
    });
    // 事实作为这个探针的输入证据挂上去：详情里能一眼看到"它当时手里有什么"。
    createdTask.evidenceIds.push(...factEvidenceIds);
    created.push(createdTask);
  }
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
  const uniqueUnknown = [...new Set(unknownStrategies)];
  const extras = {
    ...(uniqueUnknown.length ? { unknownStrategies: uniqueUnknown } : {}),
    ...(checkBuild.unknown.length ? { unknownChecks: checkBuild.unknown } : {}),
  };
  const started = created.map((task) => ({
    taskId: task.id,
    label: task.label,
    area: task.area,
    ...(task.strategy ? { strategy: task.strategy } : {}),
    ...(task.checkOf ? { checkOf: task.checkOf } : {}),
  }));
  if (!input.wait) {
    // 后台跑：宿主进程活着就继续；失败已经在 runOne 里落成任务状态。
    void all;
    return { started, settled: [], provider, concurrency, ...extras };
  }
  await all;
  return {
    started,
    settled: created.map((task) => ({
      taskId: task.id,
      state: task.state,
      findingIds: task.findingIds,
      ...(task.summary ? { summary: task.summary } : {}),
      ...(task.error ? { error: task.error } : {}),
    })),
    provider,
    concurrency,
    ...extras,
  };
}
