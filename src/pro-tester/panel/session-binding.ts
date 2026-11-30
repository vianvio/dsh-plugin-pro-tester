import type { Call, PanelSession } from './types.js';

/** 一份面板只属于一个主会话。固定 id 和工作区，所有动作和延迟轮询都沿用它。 */
export function bindPanelSession(call: Call, current: PanelSession): { call: Call; session: () => PanelSession } {
  const owner = Object.freeze({ ...current });
  return {
    session: () => owner,
    call: (endpoint, payload = {}) => {
      if (!owner.id) return Promise.reject(new Error('诊断尚未关联主会话，请先选择工作区并打开一个会话。'));
      return call(endpoint, { ...(payload as Record<string, unknown>), sessionId: owner.id });
    },
  };
}
