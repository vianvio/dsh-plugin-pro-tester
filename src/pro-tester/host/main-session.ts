/** 空白主会话先进入真实回合，才能避免 DSH 新建对话复用这个占位 session。 */
import type { Context } from '@deepseek-ai/cordis';
import { describeScope } from '../domain/scope.js';
import type { Run } from '../domain/types.js';
import { liveAgentFor } from './agents.js';
import { notifyMainSession } from './notify.js';
import { readService } from './services.js';

interface MetadataReader {
  /** DSH 0.3+/0.4+ 官方只读投影快照（0.4 起 `stateOf` 会触发弃用警告）。 */
  getProjections?(session: unknown, keys: string[]): {
    values?: { sessionListMetadata?: { blank?: boolean } | null };
    error?: unknown;
  };
  /** 兼容旧宿主/测试替身的直接投影读取。 */
  stateOf?(session: unknown, key: 'sessionListMetadata'): { blank?: boolean } | undefined;
}

function isBlankSession(projections: MetadataReader | undefined, session: unknown): boolean {
  if (!projections) return false;
  if (typeof projections.getProjections === 'function') {
    const snapshot = projections.getProjections(session, ['sessionListMetadata']);
    return !snapshot?.error && snapshot?.values?.sessionListMetadata?.blank === true;
  }
  return projections.stateOf?.(session, 'sessionListMetadata')?.blank === true;
}

const preparing = new WeakMap<object, Promise<void>>();

export async function prepareMainSession(ctx: Context, run: Run): Promise<void> {
  if (!run.sessionId) throw new Error('诊断尚未关联主会话，请先打开要诊断的会话再开始执行。');
  const parent = liveAgentFor(ctx, run.sessionId);
  if (!parent?.session) throw new Error(`诊断的主会话 ${run.sessionId} 当前不可用，请重新打开它后再试。`);
  const projections = readService<MetadataReader>(ctx, 'sessionProjections');
  // 已有真实回合无需再发启动消息；旧宿主没有此投影时保持原本的会话行为。
  if (!isBlankSession(projections, parent.session)) return;
  const pending = preparing.get(parent);
  if (pending) return pending;
  const operation = beginMainTurn(ctx, parent.session, run);
  preparing.set(parent, operation);
  try { await operation; } finally { preparing.delete(parent); }
}

async function beginMainTurn(ctx: Context, session: unknown, run: Run): Promise<void> {
  let disposeListener: (() => void) | undefined;
  let disposeEffect: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const settleOk = () => { if (!settled) { settled = true; resolve(); } };
      const settleErr = (error: Error) => { if (!settled) { settled = true; reject(error); } };
      // 必须在投递前监听：followup 可能同步开始回合。只认这个主会话，别的 turn/start 不算。
      disposeListener = ctx.on('session/event', (source: unknown, event: { type: string }) => {
        if (source === session && event.type === 'turn/start') settleOk();
      });
      timer = setTimeout(() => settleErr(new Error('主会话尚未开始诊断回合，未派发子代理；请回到主对话检查后重试。')), 10_000);
      timer.unref?.();
      if (typeof (ctx as { effect?: unknown }).effect === 'function') {
        disposeEffect = ctx.effect(
          () => () => {
            if (timer) clearTimeout(timer);
            settleErr(new Error('插件已卸载，取消等待主会话开始诊断回合。'));
          },
          'pro-tester: cancel main-session turn wait on unload',
        );
      }
      const sent = notifyMainSession(ctx, run.sessionId, [
        `开始测试专家诊断：${run.title}`,
        `范围：${describeScope(run.scope)}`,
        `诊断编号：${run.id}`,
        '本会话作为这轮诊断的主会话，后续报告、修复与复核都在这里继续。',
        '各分析方向由测试专家并行执行。请只简短确认诊断已开始，等待报告；不要重复派发探针或修改代码。',
      ].join('\n'));
      if (!sent.ok) settleErr(new Error(sent.reason));
      else if (!sent.woke) settleErr(new Error('主会话无法自动开始回合，未派发子代理；请先在主对话发送消息后重试。'));
    });
  } finally {
    settled = true;
    if (timer) clearTimeout(timer);
    disposeListener?.();
    disposeEffect?.();
  }
}
