/**
 * dsh-pro-tester —— 宿主半。
 *
 * 把一个"优秀的测试开发工程师"做成可执行的东西：**基于真实跑过的案例**（不是猜想）找出系统真正的问题
 * ——架构上的（抽象分层错误或缺失、设计模式错误、重复代码）、实现上的、测试缺口——并给出端到端与单测
 * 方案，最后交出一份别人能照着复现、照着排查的清单。
 *
 * 三件事：
 *
 * 1. **一个 skill**（`pro-tester`）：方法论。模型需要时加载全文；子代理是全新会话，不可能自己去加载，
 *    所以它们的提示词里嵌的是同一份文本（见 `method.ts` 的"一份源，两个出口"）。
 * 2. **一组工具**：开 run、**并行分派子代理**、记发现（证据等级由证据推）、记方案、看状态、出报告。
 * 3. **一条面板通道**：右侧面板把整个过程与状态实时画出来（端点清单在 `router.ts`）。
 *
 * 关于 `inject`：`tools` 必须有（要注册工具）；`connection`/`webServer` 必须有（面板那条通道要靠它们），
 * 这两条与会议助手踩过的坑一样——DSH 把 webServer 隔离了，只有顶层声明过的 fiber 才看得见它。
 * **`subagents` 不声明**：它是可选加速件，声明它会让"没装子代理提供方的部署"整个插件装不上；
 * 读不到时面板与工具会**明说**"这台宿主不能并行"，而不是安静地退化成假的并行。
 */
import type { Context } from '@deepseek-ai/cordis';
import { fileURLToPath } from 'node:url';
import { bundleMtime, describeHostBuild } from '../vendor/plugin-shared/host-build.js';
import { installRpcChannel } from '../vendor/plugin-shared/rpc-channel.js';
import { scopedToServices } from '../vendor/plugin-shared/host-scope.js';
import { sharedLog, logRpc } from '../vendor/plugin-shared/diag.js';
import { RunStore, goodTesterHome } from './pro-tester/store.js';
import { goodTesterTools } from './pro-tester/tools.js';
import { handlePanelEndpoint } from './pro-tester/router.js';
import { parallelism, type SubagentSeam } from './pro-tester/fanout.js';
import { SKILL_BODY, PHASES } from './pro-tester/method.js';

export const name = 'pro-tester';

/** 构建期由 `scripts/build.mjs` 从 package.json 注入；源码直跑（测试）时不存在。 */
declare const __PLUGIN_VERSION__: string;
export const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev';

export const inject = ['tools', 'connection', 'webServer'];

const BUILD_MARKER = `pro-tester-host ${new Date().toISOString()}`;
export const diag = sharedLog('pro-tester-host');
diag.info('load', '宿主半模块已加载', { version: PLUGIN_VERSION, bundlePath: import.meta.url, home: goodTesterHome() });
// 模块加载了但 apply 迟迟没跑 = inject 闸门没满足。这是最难查的状态（插件"装了但不在"），必须留一行。
let applied = false;
setTimeout(() => {
  if (!applied) diag.error('load', `模块加载后 20 秒仍未开始 apply：inject 未满足（需要 ${inject.join('+')}）`);
}, 20_000).unref?.();

const BUNDLE_PATH = (() => {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return '';
  }
})();
export const hostBuild = () =>
  describeHostBuild({ marker: BUILD_MARKER, bundlePath: BUNDLE_PATH, loadedAt: Date.now(), loadedMtime: bundleMtime(BUNDLE_PATH) });

export function apply(ctx: Context) {
  applied = true;
  console.warn(`[${BUILD_MARKER}]`);
  // 装不上只损失这个插件：捕获并大声记录，绝不让加载阶段抛出去（一次加载异常会把 DSH 带进安全模式，
  // 而安全模式里连卸载入口都用不了）。
  try {
    install(ctx);
  } catch (error) {
    diag.error('load', '插件加载失败（其余功能不受影响）', { error: error instanceof Error ? error.stack ?? error.message : String(error) });
    ctx.logger?.error?.(`[pro-tester] 加载失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function install(ctx: Context) {
  const store = new RunStore();
  /**
   * 读一个**可选**服务的唯一写法：`ctx.get(name)`。
   *
   * 为什么不用 `ctx.subagents` / `ctx.skills`：属性读取对没声明 inject 的服务会抛，而这两条路
   * 各有各的杀伤力——读 `subagents` 抛在工具里（每次分派都炸），读 `skills` 抛在 `install()` 里
   * （后面的工具注册与面板通道全都不会执行）。`get` 与 inject 无关，读不到就是 `undefined`。
   */
  const readService = <T>(name: string): T | undefined => {
    try {
      return ((ctx as unknown as { get?: (name: string) => unknown }).get?.(name) as T | undefined) ?? undefined;
    } catch {
      return undefined;
    }
  };
  const subagentsOf = (): SubagentSeam | undefined => {
    const service = readService<SubagentSeam>('subagents');
    return service && typeof service.start === 'function' && typeof service.list === 'function' ? service : undefined;
  };
  const availability = parallelism(subagentsOf());
  diag.info('load', '并行能力', { available: availability.available, providers: availability.providers, ...(availability.reason ? { reason: availability.reason } : {}) });

  // 1) skill：方法论。`whenToUse` 是路由用的——模型靠它决定什么时候加载这份正文。
  //
  // **必须用 `ctx.get('skills')` 而不是 `ctx.skills`**：cordis 对没声明 inject 的服务，属性读取会
  // 抛 `cannot get property "skills" without inject`，而这一句抛出去会让**后面两步全都不执行**
  // （工具没注册、面板通道没挂），症状是"插件装了但什么都没有"。`get` 才是注入无关的安全读法
  // ——与 `subagents` 同一写法，理由也一样：这两个服务在有些部署里根本不存在，声明它们会把
  // 整个插件挡在加载门槛外。
  const skills = readService<{ register?: (skill: unknown) => () => void }>('skills');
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

  // 2) 工具。
  for (const tool of goodTesterTools({ store, subagents: subagentsOf, log: (message, data) => diag.info('tool', message, data) })) {
    ctx.tools.register(tool);
  }
  diag.info('load', '工具已注册', { tools: ['tester_run', 'tester_targets', 'tester_dispatch', 'tester_finding', 'tester_plan', 'tester_status', 'tester_report'] });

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
      const reply = await handlePanelEndpoint(endpoint, payload, { store, subagents: subagentsOf(), log: (message, data) => diag.info('panel', message, data) });
      logRpc(diag, endpoint, { ok: reply.ok, ms: Date.now() - started, ...(reply.ok ? {} : { error: reply.error?.message }) });
      return reply as { ok: boolean; value?: unknown; error?: { code: string; message: string; details: Record<string, unknown> } };
    },
  });

  diag.info('load', 'apply 完成', { phases: PHASES.map((phase) => phase.id) });
}
