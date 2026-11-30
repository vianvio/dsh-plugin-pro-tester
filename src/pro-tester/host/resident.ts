/**
 * **平台侧**：起一个常驻（可续话）的子代理 / 追问 / 收干净（host/ 有 140 行上限，平台差异只放这里）。
 *
 * 三个版本均已实查：
 * * 0.2.0：`startContinuable` / `prompt` / `drainContinuableChildren`；
 * * 0.2.1：`startActivation({..., request})`（保留 activation 不 dispose）/ `prompt`（`{messageId}`）/ `drainChildren`；
 * * 0.2.2：`startActivation({...request})` 拍平顶层、`prompt` 去除了 `parentSessionId`/`mode`、按 `activation.dispose()` 精准回收。
 *
 * 三者都不抛：能力缺失与调用失败均记 `diag.warn` 并返回 `undefined`/`{ok:false}`，由调用方回落新起。
 */
import { randomUUID } from 'node:crypto';
import { diag } from './diagnostics.js';
import { withCurrentModel, type ModelSelectionSource } from './model-selection.js';
import { isFlatActivationPlatform } from './services.js';

type AnyService = Record<string, unknown>;
interface ResidentActivation {
  dispose?: () => Promise<void>;
  result?: Promise<unknown>;
}

const errMsg = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function platformOf(service: unknown): AnyService {
  const wrapped = (service as { platform?: unknown } | undefined)?.platform;
  return ((wrapped ?? service) as AnyService | undefined) ?? {};
}

/** 0.2.1 / 0.2.2 的 activation 在这里留着：drain 时按 childId 释放。 */
const activations = new Map<string, ResidentActivation>();

function rememberActivation(childId: string, activation: ResidentActivation): void {
  activations.set(childId, activation);
  if (activation.result && typeof activation.result.catch === 'function') {
    void activation.result.catch((error) => {
      diag.warn('resident', '常驻子代理后台回合异常结束', { childId, error: errMsg(error) });
    });
  }
}

/** 起一个常驻可续话的子代理；平台没有这个能力或失败时记 warn 并返回 `undefined`。 */
export async function startResident(
  service: unknown,
  input: { provider: string; label: string; text: string; parent: unknown; signal: AbortSignal },
): Promise<{ childId: string } | undefined> {
  const platform = platformOf(service);
  const request = withCurrentModel(service as ModelSelectionSource | undefined, {
    parent: input.parent, prompt: [{ type: 'text', text: input.text }],
  });

  const legacy = platform.startContinuable;
  if (typeof legacy === 'function') {
    try {
      const started = (await (legacy as (spec: unknown) => Promise<{ childId?: unknown }>).call(platform, {
        provider: input.provider, signal: input.signal, request: { ...request, label: input.label },
      })) as { childId?: unknown };
      return typeof started?.childId === 'string' ? { childId: started.childId } : undefined;
    } catch (error) {
      diag.warn('resident', '启动常驻子代理失败（startContinuable）', { provider: input.provider, label: input.label, error: errMsg(error) });
      return undefined;
    }
  }

  const activate = platform.startActivation;
  if (typeof activate !== 'function') return undefined;
  const childId = randomUUID();
  const base = { provider: input.provider, label: input.label, childId, signal: input.signal, delivery: 'caller' };
  const spec = isFlatActivationPlatform(platform) ? { ...base, ...request } : { ...base, request };
  try {
    const activation = (await (activate as (spec: unknown) => Promise<ResidentActivation & { childId?: unknown }>).call(platform, spec)) as
      | (ResidentActivation & { childId?: unknown })
      | undefined;
    const startedId = typeof activation?.childId === 'string' ? activation.childId : childId;
    if (!activation || typeof activation.dispose !== 'function') {
      diag.warn('resident', '启动常驻子代理返回缺少 dispose 句柄', { provider: input.provider, childId: startedId });
      return undefined;
    }
    rememberActivation(startedId, activation);
    return { childId: startedId };
  } catch (error) {
    diag.warn('resident', '启动常驻子代理失败（startActivation）', { provider: input.provider, label: input.label, childId, error: errMsg(error) });
    return undefined;
  }
}

/** 往常驻孩子再喂一条（信箱模型，只回"受理了没有"）。 */
export async function followup(service: unknown, sessionId: string | undefined, childId: string, text: string, signal: AbortSignal): Promise<{ ok: boolean; error?: string }> {
  const platform = platformOf(service);
  const fn = platform.prompt;
  if (typeof fn !== 'function') return { ok: false, error: '这台宿主不支持续话（没有 subagents.prompt）' };
  const requestId = `reuse-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = isFlatActivationPlatform(platform)
    ? { requestId, childSessionId: childId, delivery: 'queue', content: [{ type: 'text', text }] }
    : { requestId, parentSessionId: sessionId, childSessionId: childId, mode: 'continuable', delivery: 'queue', content: [{ type: 'text', text }] };
  try {
    const reply = (await (fn as (request: unknown, signal: AbortSignal) => Promise<{ ok?: boolean; messageId?: unknown; error?: { message?: string } }>).call(
      platform, payload, signal,
    )) as { ok?: boolean; messageId?: unknown; error?: { message?: string } };
    return reply?.ok === true || typeof reply?.messageId === 'string' ? { ok: true } : { ok: false, error: reply?.error?.message ?? '追问被拒' };
  } catch (error) {
    const reason = errMsg(error);
    diag.warn('resident', '向常驻子代理投递追问异常', { sessionId, childId, error: reason });
    return { ok: false, error: reason };
  }
}

/** 收干净选定的常驻孩子（要活的父代理；失败记 warn 不抛）。 */
export async function drainResident(service: unknown, parent: unknown, childIds: string[]): Promise<void> {
  if (!childIds.length) return;
  const platform = platformOf(service);
  const fn = platform.drainChildren ?? platform.drainContinuableChildren;
  let drainedByPlatform = false;
  try {
    if (typeof fn === 'function') {
      await (fn as (parent: unknown, ids: string[]) => Promise<void>).call(platform, parent, childIds);
      drainedByPlatform = true;
    }
  } catch (error) {
    diag.warn('resident', '平台 drain 常驻子代理失败，回退逐项 activation.dispose', { childIds, error: errMsg(error) });
  }
  if (!drainedByPlatform) {
    const results = await Promise.allSettled(childIds.map(async (id) => {
      const activation = activations.get(id);
      if (activation?.dispose) await activation.dispose();
    }));
    results.forEach((outcome, index) => {
      if (outcome.status === 'rejected') {
        diag.warn('resident', '常驻子代理 activation.dispose 失败', { childId: childIds[index], error: errMsg(outcome.reason) });
      }
    });
  }
  for (const id of childIds) activations.delete(id);
}
