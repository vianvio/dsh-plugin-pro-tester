/**
 * 面板与宿主半之间的那条通道：**协议在这里，实现按端点分在 `handlers.ts`**。
 *
 * 与 `plugin-agent-mesh` 同一个约定：端点清单只有这一份（面板从这里调，宿主半在这里答），
 * 所以两边不可能对"有哪些端点"产生分歧。端点一律返回纯数据；面板不做任何推导。
 */
import { panelHandlers } from './handlers.js';
import type { HandlerDeps } from './panel-deps.js';

/** 端点清单只有一份，住在 domain（客户端半与宿主半都读它，见 `domain/panel-endpoints.ts`）。 */
export { PANEL_ENDPOINTS } from '../domain/panel-endpoints.js';
export type { PanelEndpoint } from '../domain/panel-endpoints.js';

export interface PanelReply {
  ok: boolean;
  value?: unknown;
  error?: { code: string; message: string; details: Record<string, unknown> };
}

export type RouterDeps = HandlerDeps;

const done = (value: unknown): PanelReply => ({ ok: true, value });
const fail = (message: string): PanelReply => ({ ok: false, error: { code: 'pro-tester/error', message, details: {} } });

export async function handlePanelEndpoint(endpoint: string, payload: unknown, deps: RouterDeps): Promise<PanelReply> {
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  if (endpoint === 'pro-tester/govern') {
    return fail('端点 pro-tester/govern 已合并到 pro-tester/new（mode: "governance"）；若界面仍发起旧请求，请刷新面板或重启 DSH。');
  }
  if (!(endpoint in panelHandlers)) return fail(`Unknown Pro Tester endpoint: ${endpoint}`);
  try {
    const handler = panelHandlers[endpoint as keyof typeof panelHandlers];
    return done(await handler(body, deps));
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}
