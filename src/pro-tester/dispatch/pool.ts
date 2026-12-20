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
 * * **写 run 一律经过 `deps.mutate`（store 当前那一份），并按任务 id 定位**——理由与那次真事故写在
 *   `worker.ts` 顶部：探针自己会调 `tester_status`，而它会把 store 里的 run 换成新对象。
 */
import { describeScope, describeTargets } from '../domain/scope.js';
import { isTaskActive } from '../domain/run.js';
import { defaultStrategiesForMode } from '../domain/strategy.js';
import { collectProviderFacts, dedupeFacts, ignoreFactsOf, languageCoverageFactsOf, renderFacts } from '../analysis/collect.js';
import { createSourceAccess } from '../analysis/imports.js';
import { strategyById } from '../analysis/registry.js';
import { loadRepoConfig } from '../analysis/repo-config.js';
import { scopesOfRun, visibleScopePaths } from '../analysis/scope.js';
import { configNumber } from '../persistence/config.js';
import { pushEvent, recordEvidence, settleTask } from '../persistence/mutations.js';
import { buildCheckTasks } from './check.js';
import { childPrompt } from './prompt.js';
import { fillProbeSelfChecks, deliverPathFor, selfCheckText } from './self-check.js';
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY, pickProvider } from './provider.js';
import { cleanupAfterBatch } from './cleanup.js';
import { copyTaskState, createTask, runOne } from './worker.js';
import type { Fact } from '../analysis/types.js';
import type { Run, Task } from '../domain/types.js';
import type { DispatchDeps, DispatchResult, DispatchTaskInput } from './seam.js';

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
  /**
   * 记一条 note：**落到 store 当前那份 run 上**（理由见 `worker.ts` 顶部）。
   * 不抛：run 已经不在了（被重开/清空）就只留一行日志——绝不写进一份作废的副本。
   */
  const note = async (message: string, data?: Record<string, unknown>): Promise<void> => {
    try {
      await deps.mutate((current) => {
        if (current.id === run.id) pushEvent(current, 'note', message, data);
      });
    } catch (error) {
      (deps.logWarn ?? deps.log)?.('这条说明没落进 run', { message, error: error instanceof Error ? error.message : String(error) });
    }
  };
  if (!subagents) {
    return {
      started: [],
      settled: [],
      provider: '',
      concurrency: 0,
      unavailable: '这台宿主没有 `subagents` 服务（DSH 没装上子代理提供方），无法并行分派。请改用单机顺序验证，或装好提供方再试。',
    };
  }
  // 父代理是**硬前提**：子代理挂在 `parent.ctx` 上、驱动还读 `parent.options`；传 undefined 会在驱动里
  // 抛 `Cannot read properties of undefined (reading 'options')`——那句话对用户毫无信息量，所以判据放这里。
  if (!deps.parent) return { started: [], settled: [], provider: '', concurrency: 0, unavailable: '这次调用没有可挂的父代理，子代理建不起来（子代理要挂到父代理的 ctx 上，模型与委派深度也从父代理来）。面板那条路：先打开要测的那个会话（从设置页打开时没有会话）；工具那条路：这次执行没有归属的 agent。' };
  const { provider, unavailable } = pickProvider(subagents, input.provider);
  if (!provider) return { started: [], settled: [], provider: '', concurrency: 0, ...(unavailable ? { unavailable } : {}) };

  // 方向是**覆盖面**，不是选项：默认把全部方向放出去。收窄有四条来源，优先级从高到低：
  // 本次调用显式给的 strategies → run 里存的意图（面板多选 / tester_run）→ 仓库配置 defaultStrategies → 全部方向。
  // 收窄会在报告里留下"未跑的方向"——缺了哪一块必须看得见，而不是悄悄没有。
  const repoConfigLoaded = loadRepoConfig(run.scope.repo ?? run.scope.targets?.[0]?.repo);
  if (repoConfigLoaded.error) {
    (deps.logWarn ?? deps.log)?.('仓库 .pro-tester/config.json 解析失败，已按默认配置继续', {
      path: repoConfigLoaded.path,
      error: repoConfigLoaded.error,
    });
    await note(`仓库配置 ${repoConfigLoaded.path} 解析失败（${repoConfigLoaded.error}），已按默认配置继续`);
  }
  const repoConfig = repoConfigLoaded.config;
  const intent = (run.scope.strategies ?? []).filter((id) => strategyById(id));
  const modeDefaults = [...defaultStrategiesForMode(run.scope.mode)];
  const defaultIds = run.scope.mode === 'governance' ? modeDefaults : repoConfig.defaultStrategies?.length ? repoConfig.defaultStrategies : modeDefaults;
  const requestedStrategies = input.strategies?.length ? input.strategies : input.tasks?.length || input.checks?.length ? [] : intent.length ? intent : defaultIds;
  const timeoutBounds = { min: 10_000, max: 3_600_000 };
  const resolvedTimeout = deps.probeTimeoutMs ?? repoConfig.probeTimeoutMs ?? configNumber('DSH_PRO_TESTER_PROBE_TIMEOUT_MS', 'probeTimeoutMs', timeoutBounds);
  const resolvedIdle = deps.probeIdleTimeoutMs ?? repoConfig.probeIdleTimeoutMs ?? configNumber('DSH_PRO_TESTER_PROBE_IDLE_TIMEOUT_MS', 'probeIdleTimeoutMs', timeoutBounds);
  const effectiveDeps: DispatchDeps = {
    ...deps,
    ...(resolvedTimeout ? { probeTimeoutMs: resolvedTimeout } : {}),
    ...(resolvedIdle ? { probeIdleTimeoutMs: resolvedIdle } : {}),
  };
  const tasks: DispatchTaskInput[] = [...(input.tasks ?? [])];
  // 复核任务：同一个并发池、同一套失败隔离，只是契约不同（见 dispatch/check.ts）；自校正文在这里就带上。
  const checkBuild = buildCheckTasks(run, input.checks ?? [], (finding) => selfCheckText(deps, run, `check-${finding.id}`, 'check'));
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
  if (unknownStrategies.length) await note(`没有登记这些分析策略：${[...new Set(unknownStrategies)].join('、')}`, { unknown: [...new Set(unknownStrategies)] });
  if (checkBuild.unknown.length) await note(`要复核的发现找不到：${checkBuild.unknown.join('、')}`, { unknown: checkBuild.unknown });
  fillProbeSelfChecks(deps, run, tasks); // 探针的自校正文（复核那条已带）

  if (!tasks.length) {
    return { started: [], settled: [], provider, concurrency: 0, ...(unknownStrategies.length ? { unknownStrategies } : {}), ...(checkBuild.unknown.length ? { unknownChecks: checkBuild.unknown } : {}) };
  }

  // 并发上限：调用方给的值与插件上限取小（一个探针一份子代理，开太多会互相抢）。
  const concurrency = Math.max(1, Math.min(input.concurrency ?? DEFAULT_CONCURRENCY, MAX_CONCURRENCY));
  // 提交记录那条路：范围必须传到子代理手上，否则它会另挑一处测。
  const targets = deps.targets ?? (run.scope.targets?.length ? describeTargets(run.scope.targets) : '');
  const scopes = scopesOfRun(run);
  if (!scopes.length) await note('范围没解析出任何文件：这次没有客观事实可用，探针得自己把事实跑出来。');
  else {
    // 提交记录那条路：范围里声明的文件数与真找到的对不上时必须说一声——路径没解析对（改名/引号）、
    // 文件被删/移走，都会让事实只看了一部分，而 label 里还写着原来的条数（静默丢文件）。
    const declared = (run.scope.targets ?? []).reduce((sum, target) => sum + target.files.length, 0);
    const found = scopes.reduce((sum, scope) => sum + scope.files.length, 0);
    if (declared > found) await note(`范围内声明了 ${declared} 个改动文件，磁盘上只找到 ${found} 个：事实只看了找到的那些（其余的可能是路径没解析对、或已被删/改名）`);
  }
  const source = createSourceAccess();
  const providerFacts = new Map<string, { facts: Fact[]; failed: { provider: string; reason: string }[] }>();
  const factsOf = new Map<string, { facts: Fact[]; evidenceIds: string[] }>();
  const created: Task[] = [];
  const expected = run.id;
  // 范围展示路径在一次分派里不随任务变化：提到循环外算一次，避免每探针重复起 gitignore 检查器。
  const shownPaths = visibleScopePaths(run.scope.repo, run.scope.paths);

  for (const task of tasks) {
    const strategy = task.strategy ? strategyById(task.strategy) : undefined;
    let factsText = '';
    let factEvidenceIds: string[] = [];
    if (strategy) {
      let collected = factsOf.get(strategy.id);
      if (!collected) {
        const parts: { facts: Fact[]; failed: { provider: string; reason: string }[] }[] = [];
        for (const ref of strategy.facts) {
          let part = providerFacts.get(ref.id);
          if (!part) {
            part = await collectProviderFacts(ref.id, scopes, source);
            providerFacts.set(ref.id, part);
          }
          parts.push(part);
        }
        const facts = dedupeFacts([...ignoreFactsOf(scopes), ...languageCoverageFactsOf(scopes), ...parts.flatMap((part) => part.facts)]);
        const failed = parts.flatMap((part) => part.failed);
        // 事实按命令+输出归档成证据：**落到 store 当前那份 run 上**（理由见 `worker.ts` 顶部：
        // 探针自己会调 tester_status，而它会重读盘、换掉 run 对象）。
        const evidenceIds = await deps.mutate((current) => {
          if (current.id !== expected) return [];
          const ids = facts.map(
            (fact) =>
              recordEvidence(current, {
                command: fact.command,
                output: fact.output,
                ...(fact.exitCode === undefined ? {} : { exitCode: fact.exitCode }),
                source: `facts:${strategy.id}`,
              }).id,
          );
          pushEvent(current, 'dispatch', `策略「${strategy.label}」采集了 ${facts.length} 条事实${failed.length ? `（${failed.map((item) => item.provider).join('、')} 采集失败，已如实记录）` : ''}`, {
            strategy: strategy.id,
            facts: facts.length,
            evidence: ids.length,
          });
          return ids;
        });
        collected = { facts, evidenceIds };
        factsOf.set(strategy.id, collected);
      }
      factsText = renderFacts(collected.facts);
      factEvidenceIds = collected.evidenceIds;
    }
    // 交付路径算**一次**：同一份判据喂给提示词（"写到这里"）与任务（回收时"读这里"），两处不会漂。
    const resultFilePath = deliverPathFor(run, task.contractCheck);
    const full = childPrompt({
      runTitle: run.title,
      scope: shownPaths.join(', ') || run.scope.repo || describeScope(run.scope),
      taskLabel: task.label,
      taskArea: task.area,
      taskPrompt: task.prompt,
      ...(run.scope.repo ? { repo: run.scope.repo } : {}),
      ...(targets ? { targets } : {}),
      ...(run.scope.claim ? { claim: run.scope.claim } : {}),
      ...(strategy ? { strategy: { label: strategy.label, skill: strategy.skill } } : {}),
      ...(factsText ? { facts: factsText } : {}),
    }, deps.webRecipe(), task.contractCheck ?? '', resultFilePath ?? '');
    const createdTask = await createTask(
      deps,
      {
        label: task.label,
        area: task.area,
        prompt: full,
        provider,
        ...(strategy ? { strategy: strategy.id, strategyLabel: strategy.label } : task.strategyLabel ? { strategyLabel: task.strategyLabel } : {}),
        ...(task.checkOf ? { checkOf: task.checkOf } : {}),
        ...(resultFilePath ? { resultFilePath } : {}),
      },
      factEvidenceIds,
    );
    if (!createdTask) {
      // run 在分派过程中被换掉了：如实说，别把探针派进一份已经作废的 run。
      return { started: [], settled: [], provider, concurrency: 0, unavailable: '这次测试在分派过程中被换掉了（被重开或清空），没有派探针。重新开一次测试。' };
    }
    created.push(createdTask);
  }
  await deps.mutate((current) =>
    pushEvent(current, 'dispatch', `并行分派 ${created.length} 个探针（provider=${provider}，并发 ${concurrency}）`, {
      tasks: created.map((task) => task.label),
    }),
  );

  // 一个简单的信号量池：`pending` 里的任务谁先空出来谁先上。
  const queue = [...created];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      if (effectiveDeps.signal.aborted) break;
      const task = queue.shift();
      if (!task) return;
      await runOne(effectiveDeps, task, provider);
    }
  });
  // 一批跑完 → 收尾清理（结果已吸收进 run，中间文件与探针会话记录留在盘上只是占用）。
  const all = Promise.all(workers).then(async () => {
    if (queue.length && effectiveDeps.signal.aborted) {
      const skipped = queue.splice(0);
      const skippedIds = new Set(skipped.map((task) => task.id));
      try {
        const updated = await deps.mutate((current) => {
          if (current.id !== run.id) return [] as Task[];
          const settledSkipped: Task[] = [];
          for (const live of current.tasks) {
            if (!skippedIds.has(live.id)) continue;
            if (isTaskActive(live)) settleTask(current, live, { state: 'aborted', error: '任务已中止' });
            settledSkipped.push(live);
          }
          return settledSkipped;
        });
        const byId = new Map(updated.map((live) => [live.id, live]));
        for (const snapshot of skipped) {
          const live = byId.get(snapshot.id);
          if (live) copyTaskState(snapshot, live);
        }
      } catch (error) {
        (deps.logWarn ?? deps.log)?.('中止后排队任务落态失败（run 已经不在了？）', { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return cleanupAfterBatch(deps, run, created);
  });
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
    // `background` 一并交出去：分批派复核的那条路要等这一批落定再接下一批（`dispatch/verify.ts`）。
    return { started, settled: [], provider, concurrency, background: all, ...extras };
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
    background: all,
    ...extras,
  };
}
