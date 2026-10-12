/**
 * 面板对外的出口：面板本体（对话区的「测试专家」视图与设置页共用同一份）。
 *
 * 两个挂载点都从这里取，所以"面板只有一个实现"是结构上保证的。
 */
export { ProTesterPanel } from './view.js';
export type { PanelProps, PanelState, Selection, Call } from './types.js';
