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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
export function configFlag(env: string, key: string, fallback = false): boolean {
  const fromEnv = process.env[env];
  if (fromEnv === '1') return true;
  if (fromEnv === '0') return false;
  try {
    const path = configPath();
    if (!existsSync(path)) return fallback;
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    const value = (parsed as Record<string, unknown>)[key];
    return typeof value === 'boolean' ? value : fallback;
  } catch {
    return fallback;
  }
}

/** 全部已知的布尔开关（设置表单按这张表渲染；键名就是 config.json 里的键）。 */
export const CONFIG_FLAGS: { key: string; env: string; label: string; hint: string; defaultOn?: boolean }[] = [
  {
    key: 'fixLoop',
    env: 'DSH_PRO_TESTER_FIX_LOOP',
    label: '「开始修复」要一条条做完，不许做一半就停',
    hint: '点了「开始修复」之后，如果这一轮结束时还有条目没结论（没修、也没写回"不修/需人工确认"），宿主会把下一条推给它继续；连着几次没有推进就停手并如实说还剩几条。你在同一个会话里再发消息、或按停止，就不再催了。只影响点过「开始修复」的那个会话。',
    defaultOn: true,
  },
  {
    key: 'reuseChildren',
    env: 'DSH_PRO_TESTER_REUSE_CHILDREN',
    label: '重跑与复核复用同一个子代理',
    hint: '同一次测试里，同方向重跑 / 同一条发现再次复核会接着上次那个子代理说（带 delta 追问），吃缓存省 token；跨测试、发现被改写过一律新起。',
  },
  {
    key: 'keepTemp',
    env: 'DSH_PRO_TESTER_KEEP_TEMP',
    label: '保留中间文件（排查用）',
    hint: '一批跑完后的收尾清理会跳过 .pro-tester/results/ 下的草稿，留着排查。',
  },
  {
    key: 'keepProbeSessions',
    env: 'DSH_PRO_TESTER_KEEP_PROBE_SESSIONS',
    label: '保留探针会话记录（排查用）',
    hint: '收尾时不删探针的子会话记录——想看"它当时到底怎么跑的"才需要，平时会占空间。',
  },
];

/** 读整份配置（坏文件当空对象：读不出来不该让面板报错）。 */
export function readConfig(): Record<string, unknown> {
  try {
    const path = configPath();
    if (!existsSync(path)) return {};
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return { ...(parsed as Record<string, unknown>) };
  } catch {
    return {};
  }
}

/**
 * 写一个布尔开关（**合并**，不覆盖别的键）：设置表单点一下就走这里。
 *
 * 目录按 0700、文件按 0600 建（它在本机 home 下，没有别人要读）。写失败**抛**——这是用户按了保存，
 * 悄悄失败等于骗人（调用方把原因带回面板）。
 */
export function writeConfigFlag(key: string, value: boolean): void {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = { ...readConfig(), [key]: value };
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}

/** 这个开关的值是从哪来的（面板要如实显示：文件里设的，还是环境变量压着的）。 */
export function flagSource(env: string, key: string): 'env' | 'file' | 'default' {
  if (process.env[env] === '1' || process.env[env] === '0') return 'env';
  if (typeof readConfig()[key] === 'boolean') return 'file';
  return 'default';
}
