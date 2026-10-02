/**
 * run 文件放在哪。与会议助手同一个约定：环境变量可覆盖，默认在 home 下一个私有目录里。
 *
 * 单独成文件是为了让"状态落在哪"只有一个答案：宿主装配、工具、面板通道都从这里取，
 * 没有第二处拼路径。
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

export function goodTesterHome(): string {
  return process.env.MESH_PRO_TESTER_HOME || join(homedir(), '.agent-mesh', 'pro-tester');
}

export function runPath(): string {
  return join(goodTesterHome(), 'run.json');
}
