/**
 * 插件自己的**开关文件**：`~/.agent-mesh/pro-tester/config.json`。
 *
 * 为什么不是只有环境变量（真痛点）：DSH 是 macOS GUI 应用，**不继承 shell 的环境变量**——在终端
 * `export DSH_PRO_TESTER_REUSE_CHILDREN=1` 对它毫无影响，用户会以为"开了"其实没开（这是最坏的一种
 * 配置：看起来生效、实际没生效）。`launchctl setenv` 能用但要求重启应用、而且调试时不好来回切。
 *
 * 所以规矩是：**文件是常规入口，环境变量是覆盖**。
 *
 * * `{"reuseChildren": true}` —— 打开续话复用；
 * * `DSH_PRO_TESTER_REUSE_CHILDREN=1` / `=0` —— 环境变量优先（`=0` 能在文件开着时临时否掉，
 *   排查"是不是复用在捣乱"时很有用）；
 * * 文件不存在 / 不是合法 JSON / 键不是布尔 —— **一律当作关**（配置读不出来时不该意外打开一条
 *   依赖平台行为的新路径）。
 *
 * 读的是文件、不是缓存：面板那条路每次调用都会重新读，所以**改完不用重启 DSH**（工具那条路的装配
 * 时机在 apply，仍要重启）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { goodTesterHome } from './home.js';

/** 开关文件在哪（面板要说清"你去改哪个文件"时用它）。 */
export function configPath(): string {
  return join(goodTesterHome(), 'config.json');
}

/**
 * 读一个布尔开关：环境变量优先，其次配置文件，读不出来就是 `false`。
 *
 * `env` 形如 `DSH_PRO_TESTER_REUSE_CHILDREN`；只认 `'1'`（开）与 `'0'`（关），其它值忽略。
 */
export function configFlag(env: string, key: string): boolean {
  const fromEnv = process.env[env];
  if (fromEnv === '1') return true;
  if (fromEnv === '0') return false;
  try {
    const path = configPath();
    if (!existsSync(path)) return false;
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    return (parsed as Record<string, unknown>)[key] === true;
  } catch {
    return false;
  }
}
