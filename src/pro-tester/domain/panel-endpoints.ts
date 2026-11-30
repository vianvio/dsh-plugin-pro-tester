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
import { caseOutcomeLabel, caseOutcomeNote } from './case.js';
import type { CaseOutcome } from './types.js';

export const PANEL_ENDPOINTS = [
  'pro-tester/clear',
  'pro-tester/detail',
  'pro-tester/diagnostics',
  'pro-tester/dismiss',
  'pro-tester/dispatch',
  'pro-tester/fix',
  'pro-tester/governance',
  'pro-tester/new',
  'pro-tester/report',
  'pro-tester/repos',
  'pro-tester/resolve',
  'pro-tester/run-case',
  'pro-tester/scenario',
  'pro-tester/settings',
  'pro-tester/settings-save',
  'pro-tester/state',
  'pro-tester/stop',
  'pro-tester/verify',
  'pro-tester/watch',
] as const;

export type PanelEndpoint = (typeof PANEL_ENDPOINTS)[number];

/**
 * 「跑用例」（`pro-tester/run-case`）这条通道的**请求键名**：客户端与宿主半都读这一份。
 *
 * 为什么连键名也要有唯一来源：两边各写一个字面串时，改一边就是"点了没反应"——
 * 面板照旧发 `{id}`、宿主已经开始读 `findingId`，于是端点抛"没给 findingId"，而面板显示的是
 * 一句与真相无关的报错。契约测试（`test/panel-run-case-contract.test.ts`）用这里的构造函数
 * 去打**真端点**，就是为了让这种分叉当场变红。
 */
export const RUN_CASE_KEYS = {
  /** 这次调用属于哪个会话（面板每次必带，宿主据此取那一份 run）。 */
  session: 'sessionId',
  /** 跑哪条发现的用例（发现 id）。 */
  finding: 'findingId',
} as const;

/** 面板发「跑用例」时的请求体（`RUN_CASE_KEYS` 的唯一用户是这里的构造函数）。 */
export function runCaseRequest(sessionId: string | undefined, findingId: string): { sessionId?: string; findingId: string } {
  return { ...(sessionId ? { [RUN_CASE_KEYS.session]: sessionId } : {}), [RUN_CASE_KEYS.finding]: findingId };
}

/**
 * 「跑用例」的回话（**面板只认这几个字段**）。
 *
 * 端点的回执刻意窄：完整输出已经在证据里（`evidenceId` 指过去），跨通道只带它截断后的短版本，
 * 免得一段测试日志把面板那一屏撑爆。
 */
export interface RunCaseReply {
  /** 判词（`domain/case.ts` 的 `CaseOutcome`）：抓住现象 / 通过 / 超时 / 没跑起来。 */
  outcome: CaseOutcome;
  exitCode: number;
  /** 证据 id：输出按证据归档（面板展开能看到全文）。 */
  evidenceId: string;
  /** 输出的短版本（回话那行用它）。 */
  reply: string;
  command: string;
  file: string;
}

/** 面板上那条回话（一句话 + 该不该用红色）：**判词决定文案**，四种结局各有各的说法。 */
export function caseReplyNote(reply: Pick<RunCaseReply, 'outcome' | 'exitCode'>, label: string): { text: string; bad: boolean } {
  const note = caseOutcomeNote(reply.outcome);
  const head = `「${label}」的用例：${caseOutcomeLabel(reply.outcome)}（exit ${reply.exitCode}）`;
  // 「抓住现象」与「通过」是两种正常结局（都不是报错）；超时与没跑起来要显眼——它们不是证据。
  const bad = reply.outcome === 'timeout' || reply.outcome === 'not-run';
  return { text: `${head}——${note}`, bad };
}

/**
 * 面板人工裁决（`pro-tester/resolve`）允许写回的状态：
 * * `unfixed` —— 确认要修（退回待修复与待校验队列，保留人工说明供「开始修复」报告携带）；
 * * `fixed` —— 确认已解决（随后可点「移除已修复」清理）；
 * * `wontfix` —— 确认不修（保留发现与证据，不再进入修复队列）；
 * * `open` —— 重新打开（清除旧结论，回到待检查）。
 */
export const PANEL_RESOLVE_STATUSES = ['unfixed', 'fixed', 'wontfix', 'open'] as const;
export type PanelResolveStatus = (typeof PANEL_RESOLVE_STATUSES)[number];

export interface ResolveCheckRequest {
  sessionId?: string;
  id: string;
  status: PanelResolveStatus;
  note?: string;
}

/** 面板发「人工裁决」时的请求体：客户端与宿主共用同一份形状与键名。 */
export function resolveCheckRequest(
  sessionId: string | undefined,
  id: string,
  status: PanelResolveStatus,
  note?: string,
): ResolveCheckRequest {
  const trimmed = note?.trim();
  return {
    ...(sessionId ? { sessionId } : {}),
    id,
    status,
    ...(trimmed ? { note: trimmed } : {}),
  };
}
