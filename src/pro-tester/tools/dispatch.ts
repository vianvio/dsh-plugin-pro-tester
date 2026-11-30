/**
 * `tester_dispatch`：**并行**。把范围切成任务，同时放多个子代理出去（默认立刻返回，面板跟踪）。
 *
 * 任务分片按**模块/链路**切，不按"文件均分"——一份任务必须能独立跑完并给出结论。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { startProbes } from '../dispatch/start.js';
import { splitStrategies } from '../dispatch/start-run.js';
import { isRunnable } from '../domain/case.js';
import { nextActions } from '../reporting/status.js';
import { STRATEGY_IDS } from '../domain/strategy.js';
import { configFlag } from '../persistence/config.js';
import { requireRun, sessionOf, text, type ToolDeps, type ToolExec } from './shared.js';

export function dispatchTool(deps: ToolDeps) {
  return defineTool({
    name: 'tester_dispatch',
    description:
      '把测试任务**并行**派给多个子代理。**默认把全部分析方向放出去**（每个方向自带方法论与事实工具，宿主会先采集该方向的事实、归档成证据）；只有明确只想看某几块时才用 `strategies` 收窄——收窄后报告会把未执行的方向标成"未执行"。也可以用 `tasks` 自定义探针（可单独指定 strategy），或用 `checks` 复核待检查项（复核只回答"还在不在"，不产生新发现）。每个子代理是全新会话，会带着证据纪律与这个方向的客观事实出生。默认立刻返回、后台跑，进度与回收进来的结果实时出现在右侧面板；小批量可以传 wait:true。探针回来的每条发现都要有它实际执行过的命令与输出，否则宿主只会记成"仅静态"。',
    parameters: {
      tasks: {
        type: 'array',
        description: '要并行跑的任务（自定义探针）。也可以只用 strategies 一键按方向并行。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', description: '短名（面板上显示）。' },
            area: { type: 'string', description: '范围：模块/链路/接口。' },
            prompt: { type: 'string', description: '具体指令：要验什么、按什么路径跑、期望什么。' },
            strategy: { type: 'string', enum: STRATEGY_IDS, description: '这个任务用哪个分析策略（可选）：宿主会先采集该方向的事实、归档成证据，再连 skill 一起交给探针。' },
          },
        },
      },
      strategies: {
        type: 'array',
        items: { type: 'string', enum: STRATEGY_IDS },
        description: '**只在要收窄时才传**：默认（不传）会把全部方向放出去。收窄后报告里会标出没跑的方向。',
      },
      checks: {
        type: 'array',
        items: { type: 'string' },
        description: '复核这些待检查项（发现 id）：复核任务只回答"这条还在不在"（fixed/unfixed/unclear），不产生新发现。',
      },
      provider: { type: 'string', description: '子代理提供方，默认 spawn（干净上下文）。' },
      concurrency: { type: 'integer', description: '并发度，默认 4、上限 8。' },
      wait: { type: 'boolean', description: '等到全部结束再返回（默认 false：立刻返回，后台跑）。' },
    },
    output: text,
    isConcurrencySafe: () => true,
    async execute(args, exec: ToolExec) {
      const sessionId = sessionOf(exec);
      const store = deps.storeFor(sessionId);
      const run = await requireRun(store);
      const seam = deps.subagents();
      const { strategies, unknown } = splitStrategies(args.strategies ?? [], STRATEGY_IDS);
      if (unknown.length) {
        deps.log('tester_dispatch：被拒（没有登记这些分析方向）', { sessionId, runId: run.id, unknown });
        throw new Error(`没有登记这些分析方向：${unknown.join('、')}。这台宿主上的方向：${STRATEGY_IDS.join('、')}。`);
      }
      const reuse = deps.reuseFor ? deps.reuseFor(sessionId) : deps.reuse;
      const result = await startProbes(
        {
          store,
          sessionId,
          subagents: seam,
          parent: exec.agent,
          signal: deps.signalFor?.(sessionId) ?? exec.signal ?? new AbortController().signal,
          webRecipe: deps.webRecipe,
          contractRecipe: deps.contractRecipe,
          readResultFile: deps.readResultFile,
          cleanup: deps.cleanup,
          ...(deps.runCase && configFlag('DSH_PRO_TESTER_AUTO_RUN_CASES', 'autoRunCases')
            ? {
                autoRunCases: async (runId: string, findingIds: readonly string[]) => {
                  const current = store.current();
                  if (!current || current.id !== runId) return;
                  for (const fid of findingIds) {
                    const target = current.findings.find((f) => f.id === fid);
                    if (target?.case && isRunnable(target.case)) await deps.runCase!(store, runId, fid);
                  }
                },
              }
            : {}),
          ...(deps.trackChild ? { trackChild: deps.trackChild } : {}),
          ...(reuse ? { reuse } : {}),
          log: deps.log,
          logWarn: deps.logWarn,
        },
        run,
        {
          tasks: (args.tasks ?? []).map((task) => ({
            label: task.label ?? task.area ?? '探针',
            area: task.area ?? '未分类',
            prompt: task.prompt ?? '',
            ...(task.strategy ? { strategy: task.strategy } : {}),
          })),
          ...(strategies.length ? { strategies } : {}),
          ...(args.checks?.length ? { checks: args.checks } : {}),
          ...(args.provider ? { provider: args.provider } : {}),
          ...(args.concurrency ? { concurrency: args.concurrency } : {}),
          ...(args.wait ? { wait: true } : {}),
        },
      );
      if (result.unavailable) return JSON.stringify({ unavailable: result.unavailable, next: nextActions(run) }, null, 2);
      return JSON.stringify(
        {
          provider: result.provider,
          concurrency: result.concurrency,
          started: result.started,
          ...(result.unknownStrategies ? { unknownStrategies: result.unknownStrategies } : {}),
          ...(result.unknownChecks ? { unknownChecks: result.unknownChecks } : {}),
          ...(result.settled?.length ? { settled: result.settled } : { note: '后台执行中：用 tester_status 或右侧面板看进度；回收进来的发现与复核结论会自动写进这次测试。' }),
          next: nextActions(run),
        },
        null,
        2,
      );
    },
  });
}
