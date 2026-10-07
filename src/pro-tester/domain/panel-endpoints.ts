/**
 * 面板端点的**唯一名单**。
 *
 * 为什么放在 domain：端点名是客户端半与宿主半之间的接口契约，两边都要读它——
 * 客户端半按分层规则不许 import `panel-rpc/`（那会把宿主代码带进浏览器产物），
 * 所以名单不能住在 `panel-rpc/`；domain 是两边都能依赖的最底层。
 *
 * 三条纪律靠它成立（都有守卫测试盯着）：
 *
 * * `panel-rpc/handlers.ts` 的实现表按 `PanelEndpoint` 打字——少一个端点、多一个端点都通不过类型检查；
 * * 面板里的 `call('…')` 只许写这里登记过的名字——写错一个字母，静态测试与类型检查都会红；
 * * 客户端 `Call` 的入参类型就是它——端点名不再是一个随手写的字符串。
 */
export const PANEL_ENDPOINTS = [
  'pro-tester/state',
  'pro-tester/detail',
  'pro-tester/report',
  'pro-tester/repos',
  'pro-tester/new',
  'pro-tester/dispatch',
  'pro-tester/run-plan',
  'pro-tester/dismiss',
  'pro-tester/verify',
  'pro-tester/fix',
  'pro-tester/clear',
  'pro-tester/diagnostics',
] as const;

export type PanelEndpoint = (typeof PANEL_ENDPOINTS)[number];

export const isPanelEndpoint = (value: string): value is PanelEndpoint => (PANEL_ENDPOINTS as readonly string[]).includes(value);
