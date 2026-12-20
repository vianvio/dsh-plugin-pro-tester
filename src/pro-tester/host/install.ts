/** 宿主半的装配：skill + 九个工具 + 一条面板通道 + 持久日志 + 卸载清理（host/ 140 行上限）。 */
import type { Context } from '@deepseek-ai/cordis';
import { installRpcChannel } from '../../utils/rpc-channel.js';
import { scopedToServices } from '../../utils/host-scope.js';
import { loadRepoConfig } from '../analysis/repo-config.js';
import { contractRecipeNow } from '../analysis/json-contract.js';
import { webRecipeNow } from '../analysis/web-scripts.js';
import { parallelism } from '../dispatch/provider.js';
import { runFindingCase } from '../dispatch/run-case.js';
import { cancelAllVerifyJobs } from '../dispatch/verify-jobs.js';
import { PHASES } from '../domain/run.js';
import { SKILL_BODY } from '../method/skill.js';
import { handlePanelEndpoint } from '../panel-rpc/router.js';
import { goodTesterHome } from '../persistence/home.js';
import { pushEvent, settleOrphans } from '../persistence/mutations.js';
import { RunStores } from '../persistence/stores.js';
import { goodTesterTools, TOOL_NAMES } from '../tools/index.js';
import { caseIo, disposeActiveCases } from './case-io.js';
import { workingDirectoryFor } from './agents.js';
import { attachHostDiagnostics, BUILD_MARKER, diag, PLUGIN_VERSION } from './diagnostics.js';
import { installFixLoopFor } from './fix-loop.js';
import { logPanelCall, panelWiring, reuseSeam, sessionIdOfPayload, stopAllSessions } from './panel-wiring.js';
import { reportFileIo } from './report-io.js';
import { readResultFileFor } from './result-file.js';
import { signalFor, trackChild } from './run-control.js';
import { readService, subagentsOf } from './services.js';
import { cleanupProbeArtifacts } from './temp-clean.js';
import type { RunStore } from '../persistence/run-store.js';
import type { SubagentSeam } from '../dispatch/seam.js';

export function install(ctx: Context) {
  let closeChannel: ReturnType<typeof installRpcChannel> | undefined;
  attachHostDiagnostics(ctx as never, () => closeChannel?.());

  const stores = new RunStores({
    log: (message, data) => diag.info('store', message, data),
    logWarn: (message, data) => diag.warn('store', message, data),
  });
  const subagents = (): SubagentSeam | undefined => subagentsOf(ctx);
  const availability = parallelism(subagents());
  diag.info('load', '并行能力', { available: availability.available, providers: availability.providers, ...(availability.reason ? { reason: availability.reason } : {}) });

  // 插件卸载时全量回收所有会话的一次性/常驻子代理、复核定时器和仍在跑的用例进程组。
  ctx.effect(() => () => {
    cancelAllVerifyJobs();
    disposeActiveCases();
    return stopAllSessions(subagents());
  }, 'pro-tester: dispose active probes, verify sweeper, and case processes');

  // 0) 后台清理上一进程遗留的孤儿探针任务。
  void (async () => {
    let cleanedTotal = 0;
    for (const path of stores.paths()) {
      try {
        const cleaned = await stores.forPath(path).cleanLeftovers((run) => {
          const orphans = settleOrphans(run);
          if (orphans) pushEvent(run, 'note', `宿主重启：${orphans} 个探针没有跑完，已如实标成失败（可以重跑那些方向）`, { orphans });
          return orphans;
        });
        cleanedTotal += cleaned;
      } catch (error) {
        diag.warn('load', '清理遗留探针失败（这一个文件，不影响其余）', { path, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (cleanedTotal) diag.warn('load', '清理了上一进程遗留的探针', { orphans: cleanedTotal });
  })();

  // 1) 方法论 skill（可选服务：用 ctx.get 读取，避免无 skills 宿主加载失败）。
  const skills = readService<{ register?: (skill: unknown) => () => void }>(ctx, 'skills');
  if (skills?.register) {
    ctx.effect(
      () =>
        skills.register?.({
          name: 'pro-tester',
          description: '把"做一个优秀的测试开发工程师"变成可执行的流程：用真实跑过的证据找出架构问题（抽象分层/设计模式/重复代码）、实现错误、测试缺口、可运维性与性能损耗（含针对性联网核对最佳实践），产出可复现的 bug 列表与端到端+单测方案。',
          whenToUse: '当用户要求 review、测试、找 bug、评估质量、或问"这里有什么问题"时；以及在做完一个功能之后要验收时。配合 tester_* 工具使用。',
          content: SKILL_BODY,
          source: 'runtime',
        }) as () => void,
      'pro-tester: unregister the methodology skill',
    );
    diag.info('load', 'skill 已注册', { name: 'pro-tester' });
  } else {
    diag.warn('load', '这台宿主没有 skills 服务：方法论只以工具描述与子代理提示词的形式生效');
  }

  const runCase = (store: RunStore, runId: string, findingId: string) =>
    runFindingCase(store, runId, findingId, {
      io: caseIo,
      repoConfig: loadRepoConfig,
      log: (message, data) => diag.info('case', message, data),
      logWarn: (message, data) => diag.warn('case', message, data),
    });

  // 2) 工具与面板共享同一套停止/追踪/清理/用例执行与复用能力。
  const toolDeps: Parameters<typeof goodTesterTools>[0] = {
    sessionCwd: (agent) => workingDirectoryFor(ctx, agent),
    storeFor: (sessionId) => stores.for(sessionId), subagents, webRecipe: webRecipeNow, contractRecipe: contractRecipeNow,
    reportFile: reportFileIo, readResultFile: readResultFileFor, cleanup: cleanupProbeArtifacts, runCase, signalFor, trackChild,
    reuseFor: (sessionId) => reuseSeam({ service: subagents(), sessionId, signalFor }),
    log: (message, data) => diag.info('tool', message, data),
    logWarn: (message, data) => diag.warn('tool', message, data),
  };
  for (const tool of goodTesterTools(toolDeps)) ctx.tools.register(tool);
  diag.info('load', '工具已注册', { tools: [...TOOL_NAMES] });

  // 3) 面板 RPC 通道。
  closeChannel = installRpcChannel({
    ctx, channel: '/pro-tester', label: 'pro-tester', log: diag, scopedToServices,
    onFailure: (reason: string) => ctx.logger?.error?.(`[pro-tester] RPC 通道注册失败，面板不可用：${reason}`),
    dispatch: async (endpoint, payload) => {
      const started = Date.now();
      const diagApi = {
        list: () => diag.list(),
        adopt: (entries: unknown[], source?: string) => void diag.adopt(entries as never, source),
        info: (kind: string, message: string, data?: Record<string, unknown>) => diag.info(kind, message, data),
        warn: (kind: string, message: string, data?: Record<string, unknown>) => diag.warn(kind, message, data),
      };
      const reply = await handlePanelEndpoint(endpoint, payload, {
        ...panelWiring({
          ctx, payload, stores, subagents, webRecipeNow, contractRecipeNow,
          readResultFile: readResultFileFor, cleanupProbeArtifacts, runFindingCase: runCase, reportFileIo,
          diag: diagApi, version: PLUGIN_VERSION, buildMarker: BUILD_MARKER, goodHome: goodTesterHome(),
        }),
      });
      logPanelCall(diag, endpoint, started, reply, sessionIdOfPayload(payload));
      return reply as { ok: boolean; value?: unknown; error?: { code: string; message: string; details: Record<string, unknown> } };
    },
  });

  const loop = installFixLoopFor(ctx, { storeFor: (sessionId) => stores.for(sessionId), diag });
  diag.info('load', '修复监督', { registered: loop.registered, reason: loop.reason });
  diag.info('load', 'apply 完成', { phases: PHASES.map((phase) => phase.id), home: goodTesterHome() });
}
