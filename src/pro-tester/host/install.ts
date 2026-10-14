/**
 * 宿主半的装配：skill + 一组工具 + 一条面板通道。
 *
 * 1. **skill**（`pro-tester`）：方法论。模型需要时加载全文。
 * 2. **工具**：执行面。纪律写在 skill 里模型可以不加载；写进工具的参数与返回值里就绕不过去。
 * 3. **面板通道**：右侧面板把整个过程与状态实时画出来（端点清单在 `panel-rpc/`）。
 *
 * `subagents` 是可选加速件（**不声明 inject**：声明它会让没装子代理提供方的部署整个装不上）；
 * 读不到时面板与工具会明说"这台宿主不能并行"，而不是安静地退化成假的并行。
 */
import type { Context } from '@deepseek-ai/cordis';
import { installRpcChannel } from '../../utils/rpc-channel.js';
import { scopedToServices } from '../../utils/host-scope.js';
import { logRpc, formatReport, consumerId, type DiagEntry } from '../../utils/diag.js';
import { handlePanelEndpoint } from '../panel-rpc/router.js';
import { parallelism } from '../dispatch/provider.js';
import { SKILL_BODY } from '../method/skill.js';
import { PHASES } from '../domain/run.js';
import { RunStore } from '../persistence/run-store.js';
import { RunStores } from '../persistence/stores.js';
import { pushEvent, settleOrphans } from '../persistence/mutations.js';
import { goodTesterHome } from '../persistence/home.js';
import { goodTesterTools, TOOL_NAMES } from '../tools/index.js';
import { diag, hostBuild, PLUGIN_VERSION, BUILD_MARKER } from './diagnostics.js';
import { notifyMainSession } from './notify.js';
import { panelAgentSeams } from './agents.js';
import { runFindingCase } from '../dispatch/run-case.js';
import { caseIo } from './case-io.js';
import { reportFileIo } from './report-io.js';
import { readService, subagentsOf } from './services.js';
import { webRecipeNow } from '../analysis/web-scripts.js';
import { contractRecipeNow } from '../analysis/json-contract.js';
import { readResultFileFor } from './result-file.js';
import { registerFindingCases } from './finding-cases.js';
import { installFixLoopFor } from './fix-loop.js';
import { panelWiring } from './panel-wiring.js';
import { reuseSeam } from './panel-wiring.js';
import { signalFor } from './run-control.js';
import { cleanupProbeArtifacts } from './temp-clean.js';
import type { SubagentSeam } from '../dispatch/seam.js';

export function install(ctx: Context) {
  // **状态按会话隔离**：每个会话一份 run——工具（`exec.agent` 的会话）与面板（请求里的 sessionId）都从这里取。
  const stores = new RunStores({ log: (message, data) => diag.info('store', message, data) });
  const subagents = (): SubagentSeam | undefined => subagentsOf(ctx);
  /** 面板每次调用都带会话 id（`reuse` 名册按会话分）。 */
  const sessionIdOf = (payload: unknown): string | undefined => {
    const value = (payload as { sessionId?: unknown } | undefined)?.sessionId;
    return typeof value === 'string' && value ? value : undefined;
  };
  const availability = parallelism(subagents());
  diag.info('load', '并行能力', { available: availability.available, providers: availability.providers, ...(availability.reason ? { reason: availability.reason } : {}) });

  // 0) 上一进程留下的残局：存下来的 run 里还有"在跑/排队"的探针，只可能是宿主重启/重载时断的。
  // 不清理的后果是面板永远显示"跑着"，而探针早就没了——用户看到的正是那一幕。
  // 放到后台做（装配不该等 I/O）；期间新建的 run 不受影响（`cleanLeftovers` 的版本保护）。
  void (async () => {
    let cleanedTotal = 0;
    for (const path of stores.paths()) {
      try {
        // 读盘失败（坏文件/权限）也要留痕：清理是后台的，不能默默跳过一份读不出来的 run。
        const cleaned = await new RunStore(path, { log: (message, data) => diag.info('store', message, data) }).cleanLeftovers((run) => {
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

  // **必须用 `ctx.get('skills')` 而不是 `ctx.skills`**：cordis 对没声明 inject 的服务，属性读取会
  // 抛 `cannot get property "skills" without inject`，而这一句抛出去会让**后面两步全都不执行**
  // （工具没注册、面板通道没挂），症状是"插件装了但什么都没有"。`get` 才是注入无关的安全读法
  // ——与 `subagents` 同一写法，理由也一样：这两个服务在有些部署里根本不存在，声明它们会把
  // 整个插件挡在加载门槛外。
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
    // 没有 skills 服务不算致命：纪律还写在每个工具的 description 里，且子代理提示词自带一份。
    diag.warn('load', '这台宿主没有 skills 服务：方法论只以工具描述与子代理提示词的形式生效');
  }

  // 2) 工具。每个工具一个文件，这里只负责注册。`log` 是过程留痕、`logWarn` 是失败留痕（webRecipe 见
  // analysis/web-scripts.ts、logWarn 见 dispatch/seam.ts）；`reportFile` 同 `caseIo`，是注入进来的打盘面。
  const toolDeps: Parameters<typeof goodTesterTools>[0] = {
    storeFor: (sessionId) => stores.for(sessionId), subagents, webRecipe: webRecipeNow, contractRecipe: contractRecipeNow, reportFile: reportFileIo,
    readResultFile: readResultFileFor,
    reuse: reuseSeam({ service: subagents(), sessionId: undefined, signalFor }),
    log: (message, data) => diag.info('tool', message, data), logWarn: (message, data) => diag.warn('tool', message, data),
  };
  for (const tool of goodTesterTools(toolDeps)) ctx.tools.register(tool);
  diag.info('load', '工具已注册', { tools: [...TOOL_NAMES] });

  installRpcChannel({
    ctx,
    channel: '/pro-tester',
    label: 'pro-tester',
    log: diag,
    scopedToServices,
    onFailure: (reason: string) => ctx.logger?.error?.(`[pro-tester] RPC 通道注册失败，面板不可用：${reason}`),
    dispatch: async (endpoint, payload) => {
      const started = Date.now();
      const reply = await handlePanelEndpoint(endpoint, payload, {
        ...panelWiring({
          ctx, payload, stores, subagents, webRecipeNow, contractRecipeNow, readResultFile: readResultFileFor, cleanupProbeArtifacts, registerFindingCases,
          runFindingCase: (store, runId, findingId) => runFindingCase(store, runId, findingId, { io: caseIo, log: (message, data) => diag.info('case', message, data) }),
          reportFileIo, diag: { list: () => diag.list(), adopt: (entries, source) => void diag.adopt(entries as never, source), info: (kind, message, data) => diag.info(kind, message, data), warn: (kind, message, data) => diag.warn(kind, message, data) }, version: PLUGIN_VERSION, buildMarker: BUILD_MARKER, goodHome: goodTesterHome(),
        }),
      });
      logRpc(diag, endpoint, { ok: reply.ok, ms: Date.now() - started, ...(reply.ok ? {} : { error: reply.error?.message }) });
      return reply as { ok: boolean; value?: unknown; error?: { code: string; message: string; details: Record<string, unknown> } };
    },
  });

  const loop = installFixLoopFor(ctx, {
    storeFor: (sessionId) => stores.for(sessionId), diag,
  });
  diag.info('load', '修复监督', { registered: loop.registered, reason: loop.reason });

  diag.info('load', 'apply 完成', { phases: PHASES.map((phase) => phase.id), home: goodTesterHome() });
}
