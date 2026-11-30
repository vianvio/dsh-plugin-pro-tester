/** 面板通道与工具共用的宿主侧依赖装配（host/ 140 行上限，纯接线无业务判据）。 */
import type { Context } from '@deepseek-ai/cordis';
import { logRpc, formatReport, consumerId, type DiagEntry } from '../../utils/diag.js';
import { panelAgentSeams } from './agents.js';
import { notifyMainSession } from './notify.js';
import { prepareMainSession } from './main-session.js';
import { hostBuild } from './diagnostics.js';
import { signalFor, stopSession, trackChild, trackedSessionIds } from './run-control.js';
import type { HandlerDeps } from '../panel-rpc/panel-deps.js';
import type { RunStores } from '../persistence/stores.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import { awaitDraft, clearRoster, evictKept, keepChild, reuseEnabled, rosterSessionIds, takeKept } from './reuse.js';
import { drainResident, followup, startResident } from './resident.js';

export interface PanelWiringInput {
  ctx: Context;
  payload: unknown;
  stores: RunStores;
  subagents: () => SubagentSeam | undefined;
  webRecipeNow: () => string;
  contractRecipeNow: (input: { resultPath: string; kind: 'probe' | 'check' }) => string;
  readResultFile: NonNullable<HandlerDeps['readResultFile']>;
  cleanupProbeArtifacts: HandlerDeps['cleanup'];
  runFindingCase: NonNullable<HandlerDeps['runCase']>;
  reportFileIo: NonNullable<HandlerDeps['reportFile']>;
  diag: { list: () => DiagEntry[]; adopt: (entries: DiagEntry[], source?: string) => unknown; info: (kind: string, message: string, data?: Record<string, unknown>) => void; warn: (kind: string, message: string, data?: Record<string, unknown>) => void };
  version: string;
  buildMarker: string;
  goodHome: string;
}

/** 面板每次调用都带会话 id（复用名册按会话分）。 */
export const sessionIdOfPayload = (payload: unknown): string | undefined => {
  const value = (payload as { sessionId?: unknown } | undefined)?.sessionId;
  return typeof value === 'string' && value ? value : undefined;
};

export function panelWiring(input: PanelWiringInput): HandlerDeps {
  const subagents = input.subagents();
  return {
    storeFor: (sessionId) => input.stores.for(sessionId),
    subagents,
    webRecipe: input.webRecipeNow,
    contractRecipe: input.contractRecipeNow,
    readResultFile: input.readResultFile,
    cleanup: input.cleanupProbeArtifacts,
    signalFor,
    trackChild,
    stopSession: (sessionId?: string) => stopEverything(subagents, sessionId, stopSession),
    reuse: reuseSeam({ service: subagents, sessionId: sessionIdOfPayload(input.payload), signalFor }),
    log: (message, data) => input.diag.info('panel', message, data),
    logWarn: (message, data) => input.diag.warn('panel', message, data),
    notifyMainSession: (sessionId, text) => notifyMainSession(input.ctx, sessionId, text),
    prepareMainSession: (run) => prepareMainSession(input.ctx, run),
    ...panelAgentSeams(input.ctx),
    hostBuild: () => hostBuild(),
    runCase: input.runFindingCase,
    reportFile: input.reportFileIo,
    diagnostics: {
      report: (consumer) => formatReport({ plugin: '测试专家', version: input.version, consumerId: consumer, hostId: input.buildMarker, entries: input.diag.list() }),
      adopt: (entries, source) => input.diag.adopt(entries as DiagEntry[], source),
      consumerId: () => consumerId(),
    },
  };
}

/** 与 `panelWiring` 配套的 RPC 留痕行（带 `sessionId` 关联，供 `host/install.ts` 唯一调用）。 */
export const logPanelCall = (
  diag: Parameters<typeof logRpc>[0],
  endpoint: string,
  started: number,
  reply: { ok: boolean; error?: { code?: string; message?: string } },
  sessionId?: string,
): void =>
  logRpc(diag, endpoint, {
    ok: reply.ok,
    ms: Date.now() - started,
    ...(sessionId ? { sessionId } : {}),
    ...(reply.ok ? {} : { error: reply.error?.message, ...(reply.error?.code ? { code: reply.error.code } : {}) }),
  });

/** 装配用的工厂：把平台的常驻能力 + 名册包成 `DispatchDeps.reuse`。 */
export function reuseSeam(input: {
  service: unknown;
  sessionId: string | undefined;
  signalFor: (sessionId?: string) => AbortSignal;
}): NonNullable<HandlerDeps['reuse']> {
  const modelKey = (key: string, parent: unknown): string => {
    const model = (input.service as SubagentSeam | undefined)?.currentModelOptions?.(parent);
    return model ? `${key}|model:${JSON.stringify([model.provider, model.model, model.reasoningEffort ?? null])}` : key;
  };
  return {
    enabled: reuseEnabled(),
    take: (key, parent) => {
      const kept = takeKept(input.sessionId, modelKey(key, parent), input.service);
      return kept ? { childId: kept.childId } : undefined;
    },
    keep: (key, childId, parent) => keepChild(input.sessionId, modelKey(key, parent), childId, parent, input.service),
    evict: (key, parent) => evictKept(input.sessionId, modelKey(key, parent), input.service),
    drain: (childId, parent) => drainResident(input.service, parent, [childId]),
    followup: (childId, text) => followup(input.service, input.sessionId, childId, text, input.signalFor(input.sessionId)),
    awaitDraft: (path, since, timeoutMs, run) => awaitDraft(path, since, timeoutMs, input.signalFor(input.sessionId), run),
    startResident: (request) => startResident(input.service, request),
  };
}

/** 「停止」的完整版：先停一次性子代理，再把常驻的续话孩子收干净。 */
export async function stopEverything(
  service: unknown,
  sessionId: string | undefined,
  stop: (sessionId?: string) => Promise<{ children: number; errors: string[] }>,
): Promise<{ children: number; errors: string[] }> {
  const report = await stop(sessionId);
  const kept = clearRoster(sessionId);
  for (const parent of new Set(kept.map((item) => item.parent))) {
    await drainResident(service, parent, kept.filter((item) => item.parent === parent).map((item) => item.childId));
  }
  return { children: report.children + kept.length, errors: report.errors };
}

/** 插件卸载时遍历全部已知会话，回收所有一次性与常驻子代理句柄。 */
export async function stopAllSessions(service: unknown): Promise<void> {
  const keys = new Set<string>([...trackedSessionIds(), ...rosterSessionIds()]);
  await Promise.allSettled([...keys].map((key) => stopEverything(service, key === '__no-session__' ? undefined : key, stopSession)));
}
