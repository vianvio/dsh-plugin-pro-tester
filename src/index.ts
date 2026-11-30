/**
 * dsh-pro-tester —— 宿主半入口。
 *
 * 把一个"优秀的测试开发工程师"做成可执行的东西：**基于真实跑过的案例**（不是猜想）找出系统
 * 真正的问题——架构上的（抽象分层错误或缺失、设计模式错误、重复代码）、实现上的、测试缺口——
 * 并给出端到端与单测方案，最后交出一份别人能照着复现、照着排查的清单。
 *
 * 这个入口只做三件与"插件生命周期"有关的事：声明依赖、记录加载、把装配交给 `host/install.ts`。
 * 具体的东西在分层里：领域规则（domain）、落盘（persistence）、git（git）、并行分派（dispatch）、
 * 报告（reporting）、工具（tools）、面板通道（panel-rpc）、面板 UI（panel）。
 */
import type { Context } from '@deepseek-ai/cordis';
import { BUILD_MARKER, PLUGIN_VERSION, diag, hostBuild } from './pro-tester/host/diagnostics.js';
import { install } from './pro-tester/host/install.js';
import { goodTesterHome } from './pro-tester/persistence/home.js';

export const name = 'pro-tester';

export { PLUGIN_VERSION, hostBuild, diag };

/**
 * 必须注入的三项：
 *
 * * `tools` —— 要注册 9 个 tester_* 工具；
 * * `connection` / `webServer` —— 面板那条通道要靠它们（DSH 把 webServer 隔离了，只有顶层
 *   声明过的 fiber 才看得见它，会议助手拆包时踩过同一个坑）。
 *
 * `subagents` 与 `skills` **刻意不在这里**：它们是可选件，声明它们会让没有这两项服务的部署
 * 整个插件装不上。读法见 `host/services.ts`。
 */
export const inject = ['tools', 'connection', 'webServer'];

diag.info('load', '宿主半模块已加载', { version: PLUGIN_VERSION, bundlePath: import.meta.url, home: goodTesterHome() });

// 模块加载了但 apply 迟迟没跑 = inject 闸门没满足。这是最难查的状态（插件"装了但不在"），必须留一行。
let applied = false;
setTimeout(() => {
  if (!applied) diag.error('load', `模块加载后 20 秒仍未开始 apply：inject 未满足（需要 ${inject.join('+')}）`);
}, 20_000).unref?.();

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
