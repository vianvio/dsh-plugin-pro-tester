/**
 * 一次测试的状态放在哪。与会议助手同一个约定：环境变量可覆盖，默认在 home 下一个私有目录里。
 *
 * **按会话隔离**：每个会话一份 run 文件（`runs/<会话 id>.json`）。同一个人常常同时开着几个会话
 * （不同工作区、不同任务），而"这次测试"属于**打开面板的那个会话**——全局一个文件会让 A 会话的
 * 诊断结论原封不动出现在 B 会话的面板上（真事故：用户报"不同会话打开内容是同一个诊断结论"）。
 *
 * 单独成文件是为了让"状态落在哪"只有一个答案：宿主装配、工具、面板通道都从这里取，
 * 没有第二处拼路径。
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 拿不到会话 id 时（例如从设置页打开面板）落在这个桶里，不与会话混在一起。 */
export const NO_SESSION = '__no-session__';

export function goodTesterHome(): string {
  return process.env.MESH_PRO_TESTER_HOME || join(homedir(), '.agent-mesh', 'pro-tester');
}

/** 会话 id → 文件名。会话 id 是 `session-<uuid>` 这种形状，但仍然过一遍白名单，免得拼出不存在的路径。 */
export function sessionKey(sessionId?: string): string {
  const trimmed = sessionId?.trim();
  return trimmed ? trimmed.replace(/[^A-Za-z0-9._-]/g, '_') : NO_SESSION;
}

/** 这个会话的 run 文件。 */
export function runPath(sessionId?: string): string {
  return join(goodTesterHome(), 'runs', `${sessionKey(sessionId)}.json`);
}

/** 旧版（没有会话隔离时）的全局文件：只用来做一次性迁移。 */
export function legacyRunPath(): string {
  return join(goodTesterHome(), 'run.json');
}

export const hasLegacyRun = (): boolean => existsSync(legacyRunPath());

/** 全部会话的 run 文件（启动时的残局清理要挨个看）。 */
export function runFiles(): string[] {
  const dir = join(goodTesterHome(), 'runs');
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** 确保 `runs/` 存在（迁移与首次落盘都要它）。 */
export function ensureRunsDir(): void {
  try {
    mkdirSync(join(goodTesterHome(), 'runs'), { recursive: true, mode: 0o700 });
  } catch {
    // 建不了目录就让后面的写盘去报错：这里吞掉不会掩盖问题。
  }
}
