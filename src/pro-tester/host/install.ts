/**
 * 宿主半的装配：skill + 一组工具 + 一条面板通道。
 *
 * 三件事各自的理由：
 *
 * 1. **skill**（`pro-tester`）：方法论。模型需要时加载全文。
 * 2. **工具**：执行面。纪律写在 skill 里模型可以不加载；写进工具的参数与返回值里就绕不过去。
 * 3. **面板通道**：右侧面板把整个过程与状态实时画出来（端点清单在 `panel-rpc/`）。
 *
 * 关于 `subagents`：它是可选加速件，**不声明 inject**——声明它会让"没装子代理提供方的部署"
 * 整个插件装不上。读不到时面板与工具会明说"这台宿主不能并行"，而不是安静地退化成假的并行。
 */
import type { Context } from '@deepseek-ai/cordis';
import { installRpcChannel } from '../../../vendor/plugin-shared/rpc-channel.js';
import { scopedToServices } from '../../../vendor/plugin-shared/host-scope.js';
import { logRpc } from '../../../vendor/plugin-shared/diag.js';
import { handlePanelEndpoint } from '../panel-rpc/router.js';
import { parallelism } from '../dispatch/provider.js';
import { SKILL_BODY, PHASES } from '../method/skill.js';
import { RunStore } from '../persistence/run-store.js';
import { goodTesterHome } from '../persistence/home.js';
import { goodTesterTools, TOOL_NAMES } from '../tools/index.js';
import { diag } from './diagnostics.js';
import { notifyMainSession } from './notify.js';
import { readService, subagentsOf } from './services.js';
import type { SubagentSeam } from '../dispatch/seam.js';

export function install(ctx: Context) {
  const store = new RunStore();
  const subagents = (): SubagentSeam | undefined => subagentsOf(ctx);
  const availability = parallelism(subagents());
  diag.info('load', '并行能力', { available: availability.available, providers: availability.providers, ...(availability.reason ? { reason: availability.reason } : {}) });

  // 1) skill：方法论。`whenToUse` 是路由用的——模型靠它决定什么时候加载这份正文。
  //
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
          description: '把"做一个优秀的测试开发工程师"变成可执行的流程：用真实跑过的证据找出架构问题（抽象分层/设计模式/重复代码）、实现错误与测试缺口，产出可复现的 bug 列表与端到端+单测方案。',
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

  // 2) 工具。每个工具一个文件，这里只负责注册。
  for (const tool of goodTesterTools({ store, subagents, log: (message, data) => diag.info('tool', message, data) })) {
    ctx.tools.register(tool);
  }
  diag.info('load', '工具已注册', { tools: [...TOOL_NAMES] });

  // 3) 面板通道。
  installRpcChannel({
    ctx,
    channel: '/pro-tester',
    label: 'pro-tester',
    log: diag,
    scopedToServices,
    onFailure: (reason: string) => {
      ctx.logger?.error?.(`[pro-tester] RPC 通道注册失败，右侧面板不可用：${reason}`);
    },
    dispatch: async (endpoint, payload) => {
      const started = Date.now();
      const reply = await handlePanelEndpoint(endpoint, payload, {
        store,
        subagents: subagents(),
        log: (message, data) => diag.info('panel', message, data),
        // 「开始修复」的投递口；没有 agents 服务时面板会如实报错。
        notifyMainSession: (sessionId, text) => notifyMainSession(ctx, sessionId, text),
      });
      logRpc(diag, endpoint, { ok: reply.ok, ms: Date.now() - started, ...(reply.ok ? {} : { error: reply.error?.message }) });
      return reply as { ok: boolean; value?: unknown; error?: { code: string; message: string; details: Record<string, unknown> } };
    },
  });

  diag.info('load', 'apply 完成', { phases: PHASES.map((phase) => phase.id), home: goodTesterHome() });
}
