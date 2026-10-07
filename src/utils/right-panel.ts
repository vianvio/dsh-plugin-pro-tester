// vendored：plugin-shared | 同步锚点与基线校验和见 src/utils/VENDOR.json（改了这里先同步、再更新基线）
/**
 * 让出右侧栏——mesh 面板和 DSH 自己的右侧内容抢的是同一列，进场前必须先让位。
 *
 * 这一步在 DSH 0.1.5 上踩过真坑：0.1.2 的 `ctx.layout.closeDetails()` 是**控制器**，
 * 调它真的把详情列关掉；0.1.5 把右侧栏拆成了两层——
 *
 *  * 真正的内容与开合在 `ctx.sidebarRight`（带标签页的右侧栏）：要关掉**活动标签页**；
 *  * `ctx.layout` 只剩一个**上报面**：`closeRightbar()` 只是在告诉几何观察者"它关了"，
 *    本身不关任何东西。
 *
 * 而 `closeDetails` 这个名字在 0.1.5 里**直接没了**（运行时 `TypeError`：点开面板即炸），
 * 所以这里按能力探测而不是按版本号判断：谁能关就调谁，两个版本的叫法都试一遍。
 *
 * 读服务用 `ctx.get` 而不是属性：cordis 对**没有声明 inject** 的服务，属性读取会抛
 * `cannot get property ... without inject`，`get` 才是注入无关的安全读法（同
 * plugins/plugin-meeting/src/voice/services.ts 的 optionalService）。
 */
import type {Context} from '@deepseek-ai/cordis';

/** 0.1.5 右侧栏控制器里这里用得到的两个方法。 */
export interface SidebarRightSeam {
  active?: () => {id?: unknown} | undefined;
  close?: (id: unknown) => void;
}

/** 布局面上的右侧动作：两个版本的名字都在这里。 */
export interface LayoutPanelSeam {
  closeRightbar?: () => void;
  closeDetails?: () => void;
}

function optionalSeam<T>(ctx: Context, name: string): T | undefined {
  try{return (ctx as {get?: (name: string) => unknown}).get?.(name) as T | undefined;}catch{return undefined;}
}

/**
 * 按能力让出右侧栏：0.1.5 关活动标签页，0.1.2 调旧名字。
 * 抽成纯函数是为了让"两个版本各自的这条路"能被单测直接钉住。
 */
export function yieldRightPanelWith(services: {sidebarRight?: SidebarRightSeam; layout?: LayoutPanelSeam}): void {
  const active = services.sidebarRight?.active?.();
  if (active?.id !== undefined && typeof services.sidebarRight?.close === 'function') {
    services.sidebarRight.close(active.id);
    return;
  }
  if (typeof services.layout?.closeRightbar === 'function') {
    services.layout.closeRightbar();
    return;
  }
  services.layout?.closeDetails?.();
}

/** 让出右侧栏；见上面对两个版本差异的说明。 */
export function yieldRightPanel(ctx: Context): void {
  yieldRightPanelWith({sidebarRight: optionalSeam(ctx, 'sidebarRight'), layout: optionalSeam(ctx, 'layout')});
}
