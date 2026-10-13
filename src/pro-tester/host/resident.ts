/**
 * **平台侧**：起一个常驻（可续话）的子代理 / 追问 / 收干净。
 *
 * 单独成文件是因为 `host/` 的装配文件有 140 行上限，而这三个调用是**唯一**跟平台形状绑在一起的地方
 * （`startContinuable` / `prompt` / `drainContinuableChildren`，形状实查于 DSH 0.2.0）——单独放，
 * 平台换版本时只有这一个文件要改。
 *
 * 三者都**不抛**：能力缺失（提供方没有 `prepareContinuable`）与调用失败都返回 `undefined`/`{ok:false}`，
 * 由调用方回落"新起一个"——复用是优化，不是正确性的前提。
 */
/**
 * 平台侧：起一个常驻孩子 / 追问 / 收干净（形状实查于 DSH 0.2.0；能力缺失就回落，不抛）。
 *
 * `service` 用 `unknown` 收口：插件不把平台的类型引进来，平台换版本时只有这一个地方要改。
 */
type AnyService = Record<string, unknown>;

/** 起一个常驻可续话的子代理；平台没有这个能力就 `undefined`。 */
export async function startResident(
  service: unknown,
  input: { provider: string; label: string; text: string; parent: unknown; signal: AbortSignal },
): Promise<{ childId: string } | undefined> {
  const fn = (service as AnyService | undefined)?.startContinuable;
  if (typeof fn !== 'function') return undefined;
  try {
    const started = (await (fn as (spec: unknown) => Promise<{ childId?: unknown }>).call(service, {
      provider: input.provider,
      signal: input.signal,
      request: { parent: input.parent, label: input.label, prompt: [{ type: 'text', text: input.text }] },
    })) as { childId?: unknown };
    return typeof started?.childId === 'string' ? { childId: started.childId } : undefined;
  } catch {
    // 提供方不支持续话（`UNSUPPORTED_CAPABILITY`）等：回落新起，不把一次测试搞挂。
    return undefined;
  }
}

/** 往常驻孩子再喂一条（信箱模型，只回"受理了没有"）。 */
export async function followup(service: unknown, sessionId: string | undefined, childId: string, text: string, signal: AbortSignal): Promise<{ ok: boolean; error?: string }> {
  const fn = (service as AnyService | undefined)?.prompt;
  if (typeof fn !== 'function') return { ok: false, error: '这台宿主不支持续话（没有 subagents.prompt）' };
  try {
    const reply = (await (fn as (request: unknown, signal: AbortSignal) => Promise<{ ok?: boolean; error?: { message?: string } }>).call(
      service,
      {
        requestId: `reuse-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        parentSessionId: sessionId,
        childSessionId: childId,
        mode: 'continuable',
        delivery: 'queue',
        content: [{ type: 'text', text }],
      },
      signal,
    )) as { ok?: boolean; error?: { message?: string } };
    return reply?.ok === true ? { ok: true } : { ok: false, error: reply?.error?.message ?? '追问被拒' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 收干净选定的常驻孩子（要活的父代理；失败不抛）。 */
export async function drainResident(service: unknown, parent: unknown, childIds: string[]): Promise<void> {
  const fn = (service as AnyService | undefined)?.drainContinuableChildren;
  if (typeof fn !== 'function' || !childIds.length) return;
  try {
    await (fn as (parent: unknown, ids: string[]) => Promise<void>).call(service, parent, childIds);
  } catch {
    /* 收不掉就算了：它最多占一个并发名额，下一次 TTL 还会再试 */
  }
}
