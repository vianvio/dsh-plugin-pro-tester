/**
 * 面板对外的两个出口：面板本体与输入框旁的开关。
 *
 * 客户端的两个挂载点（输入框按钮 / 共享 dock / 设置页）都从这里取，所以"面板只有一个实现"
 * 是结构上保证的。
 */
export { ProTesterPanel } from './view.js';
export { ProTesterToggle, PANEL_ID } from './toggle.js';
export type { PanelProps, PanelState, Selection, Call } from './types.js';
