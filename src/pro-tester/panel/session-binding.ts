import type { Call, PanelSession } from './types.js';

/** 固定所属会话。目录快照仅用于宿主未找到该会话时的回退。 */
export function bindPanelSession(call: Call, current: PanelSession, readCwd?: (id: string) => string | undefined) {
  const owner = Object.freeze({ ...current });
  const snapshotCwd = () => (owner.id ? readCwd?.(owner.id) : undefined) ?? owner.cwd;
  return {
    session: (): PanelSession => {
      const cwd = snapshotCwd();
      return cwd ? { id: owner.id, cwd } : owner;
    },
    call: (endpoint: Parameters<Call>[0], payload: unknown = {}) => {
      if (!owner.id) return Promise.reject(new Error('诊断尚未关联主会话，请先选择工作区并打开一个会话。'));
      const body = { ...(payload as Record<string, unknown>), sessionId: owner.id };
      const fallback = 'cwd' in body && !body.cwd ? snapshotCwd() : undefined;
      return call(endpoint, fallback ? { ...body, snapshotCwd: fallback } : body);
    },
  };
}
