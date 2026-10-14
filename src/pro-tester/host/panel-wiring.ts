/**
 * 面板通道那条路的**依赖装配**（从 `install.ts` 搬出来的：装配层有 140 行上限，而这一坨是纯接线）。
 *
 * 为什么单开一个文件而不是塞回 install：`host/` 的规矩是"装配文件越薄越好"，而这里每一项都对应
 * 一个**可选能力**（子代理、agents、落盘、复用续话），逐项写清"没有它的时候会怎样"比挤在一行里强。
 */
import type { Context } from '@deepseek-ai/cordis';
import { logRpc, formatReport, consumerId, type DiagEntry } from '../../utils/diag.js';
import { panelAgentSeams } from './agents.js';
import { notifyMainSession } from './notify.js';
import { hostBuild } from './diagnostics.js';
import { signalFor, stopSession, trackChild } from './run-control.js';
import type { HandlerDeps } from '../panel-rpc/panel-deps.js';
import type { RunStores } from '../persistence/stores.js';
import type { SubagentSeam } from '../dispatch/seam.js';
import { awaitDraft, clearRoster, keepChild, reuseEnabled, takeKept } from './reuse.js';
import { drainResident, followup, startResident } from './resident.js';

export interface PanelWiringInput {
  ctx: Context;
  payload: unknown;
  stores: RunStores;
  subagents: () => SubagentSeam | undefined;
  webRecipeNow: () => string;
  contractRecipeNow: (input: { resultPath: string; kind: 'probe' | 'check' }) => string;
  /** 读交付文件（宿主注入；见 `dispatch/seam.ts` 的 `DispatchDeps.readResultFile`）。 */
  readResultFile: NonNullable<HandlerDeps['readResultFile']>;
  cleanupProbeArtifacts: HandlerDeps['cleanup'];
  registerFindingCases: HandlerDeps['registerCases'];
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
    registerCases: input.registerFindingCases,
    signalFor,
    trackChild,
    // 「停止」要连**常驻的**一起收干净（续话式的孩子不在 trackChild 那份名册里）；复用默认关。
    stopSession: (sessionId?: string) => stopEverything(subagents, sessionId, stopSession),
    reuse: reuseSeam({ service: subagents, sessionId: sessionIdOfPayload(input.payload), signalFor }),
    log: (message, data) => input.diag.info('panel', message, data),
    logWarn: (message, data) => input.diag.warn('panel', message, data),
    notifyMainSession: (sessionId, text) => notifyMainSession(input.ctx, sessionId, text),
    ...panelAgentSeams(input.ctx),
    hostBuild: () => hostBuild(),
    runCase: input.runFindingCase,
    reportFile: input.reportFileIo,
    // 「诊断」的读侧：把客户端上送的日志并进宿主环形缓冲，再合成一份可直接复制的报告。
    diagnostics: {
      report: (consumer) => formatReport({ plugin: '测试专家', version: input.version, consumerId: consumer, hostId: input.buildMarker, entries: input.diag.list() }),
      adopt: (entries, source) => input.diag.adopt(entries as DiagEntry[], source),
      consumerId: () => consumerId(),
    },
  };
}

/** 与 `panelWiring` 配套的日志行（install 只调它，避免装配层出现第二处 RPC 细节）。 */
export const logPanelCall = (diag: PanelWiringInput['diag'], endpoint: string, started: number, reply: { ok: boolean; error?: { message?: string } }): void =>
  logRpc(diag as never, endpoint, { ok: reply.ok, ms: Date.now() - started, ...(reply.ok ? {} : { error: reply.error?.message }) });

/** 装配用的工厂：把平台的四项能力 + 名册包成 `DispatchDeps.reuse`（install/panel-wiring 保持只剩接线）。 */
export function reuseSeam(input: {
  service: unknown;
  sessionId: string | undefined;
  signalFor: (sessionId?: string) => AbortSignal;
}): {
  enabled: boolean;
  take: (key: string) => { childId: string } | undefined;
  keep: (key: string, childId: string, parent: unknown) => void;
  followup: (childId: string, text: string) => Promise<{ ok: boolean; error?: string }>;
  awaitDraft: (path: string, since: number, timeoutMs: number) => Promise<string | undefined>;
  startResident: (input: { provider: string; label: string; text: string; parent: unknown; signal: AbortSignal }) => Promise<{ childId: string } | undefined>;
} {
  return {
    enabled: reuseEnabled(),
    take: (key) => {
      const kept = takeKept(input.sessionId, key);
      return kept ? { childId: kept.childId } : undefined;
    },
    keep: (key, childId, parent) => keepChild(input.sessionId, key, childId, parent),
    followup: (childId, text) => followup(input.service, input.sessionId, childId, text, input.signalFor(input.sessionId)),
    awaitDraft: (path, since, timeoutMs) => awaitDraft(path, since, timeoutMs),
    startResident: (request) => startResident(input.service, request),
  };
}

/** 「停止」的完整版：先停一次性子代理，再把常驻的续话孩子收干净（要活的父代理）。 */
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
