import type { Run } from './types.js';

/** 已绑定的诊断不允许改投另一个主会话；旧记录沿用调用方明确提供的会话。 */
export function sessionIdForRun(run: Pick<Run, 'sessionId'>, requested?: string): string | undefined {
  if (run.sessionId && requested && run.sessionId !== requested) {
    throw new Error(`这次诊断已绑定主会话 ${run.sessionId}，不能改投会话 ${requested}。请返回原主会话继续。`);
  }
  return run.sessionId ?? requested;
}
