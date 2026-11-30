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
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { goodTesterHome } from './home.js';

let lastReadError: { path: string; reason: string } | undefined;
let lastWarned: { key: string; at: number } | undefined;
let configWriteQueue: Promise<void> = Promise.resolve();

/** 最近一次读配置文件出错的留痕（坏 JSON 不再静默消失，供设置页/日志排查）。 */
export function lastConfigReadError(): { path: string; reason: string } | undefined {
  return lastReadError;
}

/** 开关文件在哪（面板要说清"你去改哪个文件"时用它）。 */
export function configPath(): string {
  return join(goodTesterHome(), 'config.json');
}

function warnConfigErrorOnce(key: string, err: { path: string; reason: string }): void {
  const sig = `${err.path}|${err.reason}`;
  const now = Date.now();
  if (lastWarned && lastWarned.key === sig && now - lastWarned.at < 30_000) return;
  lastWarned = { key: sig, at: now };
  console.warn(`[pro-tester] 配置文件读取失败，开关 ${key} 已按默认值回退 (${err.path}): ${err.reason}`);
}

/**
 * 读一个布尔开关：环境变量优先，其次配置文件（复用 `readConfig()` 留痕），读不出来就是 `fallback`。
 *
 * `env` 形如 `DSH_PRO_TESTER_REUSE_CHILDREN`；只认 `'1'`（开）与 `'0'`（关），其它值忽略。
 */
export function configFlag(env: string, key: string, fallback = false): boolean {
  const fromEnv = process.env[env];
  if (fromEnv === '1') return true;
  if (fromEnv === '0') return false;
  const parsed = readConfig();
  if (lastReadError) warnConfigErrorOnce(key, lastReadError);
  const value = parsed[key];
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * 读一个正整数配置：环境变量优先，其次开关文件；越界或非有限数字返回 `undefined`。
 */
export function configNumber(env: string, key: string, bounds: { min: number; max: number }): number | undefined {
  const parse = (raw: unknown): number | undefined => {
    const num = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw.trim()) : Number.NaN;
    return Number.isFinite(num) && num >= bounds.min && num <= bounds.max ? Math.floor(num) : undefined;
  };
  const fromEnv = parse(process.env[env]);
  if (fromEnv !== undefined) return fromEnv;
  return parse(readConfig()[key]);
}

/** 全部已知的布尔开关（设置表单按这张表渲染；键名就是 config.json 里的键）。 */
export const CONFIG_FLAGS: { key: string; env: string; label: string; hint: string; defaultOn?: boolean }[] = [
  {
    key: 'fixLoop',
    env: 'DSH_PRO_TESTER_FIX_LOOP',
    label: '「开始修复」要一条条做完，不许做一半就停',
    hint: '点了「开始修复」之后，如果这一轮结束时还有条目没结论，宿主会把**下一条**推给它继续（清单本来是一条一条走的：每条要么修掉，要么写回"不修/需人工确认"）。你在同一个会话里再发消息、或按停止，就不再推了。只影响点过「开始修复」的那个会话。',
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
  {
    key: 'autoRunCases',
    env: 'DSH_PRO_TESTER_AUTO_RUN_CASES',
    label: '探针回收后自动执行其可执行用例',
    hint: '探针交回自带 case 的发现后，宿主自动落盘真跑并把结果（抓住/通过/超时）写回该发现，当场核验探针结论。',
  },
  {
    key: 'capProbeEffort',
    env: 'DSH_PRO_TESTER_CAP_PROBE_EFFORT',
    label: '探针思考档位封顶为 medium（加速并发分析）',
    hint: '当主会话使用 high / xhigh / max 深度思考时，并行探针自动按 medium 执行（不改主会话），可明显减少桥接模型步数与等待时间。',
  },
];

/** 读整份配置（坏文件回空对象不让面板崩，但保留错误留痕供排查）。 */
export function readConfig(): Record<string, unknown> {
  const path = configPath();
  try {
    if (!existsSync(path)) {
      lastReadError = undefined;
      return {};
    }
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      lastReadError = { path, reason: '配置文件顶层不是 JSON 对象' };
      return {};
    }
    lastReadError = undefined;
    return { ...(parsed as Record<string, unknown>) };
  } catch (error) {
    lastReadError = { path, reason: error instanceof Error ? error.message : String(error) };
    return {};
  }
}

/**
 * 写一个布尔开关（**串行排队 + 合并**，不覆盖别的键）：设置表单点一下就走这里。
 *
 * 1. 进程内按 FIFO 串行化，防止并发切换开关互相覆盖丢更新；
 * 2. 若现有 `config.json` 已损坏（`lastReadError` 非空），**拒绝静默覆写清空旧键**，明确抛错要求先修复或删除坏文件；
 * 3. 走原子写（`@deepseek-ai/dsh-atomic-write`），目录按 0700、文件按 0600 建。
 */
export async function writeConfigFlag(key: string, value: boolean): Promise<void> {
  const run = configWriteQueue.catch(() => undefined).then(async () => {
    const path = configPath();
    const current = readConfig();
    if (lastReadError) {
      throw new Error(`配置文件 ${lastReadError.path} 损坏（${lastReadError.reason}），为防止清空其余旧配置已拒绝覆写；请先修复或删除该文件后再保存。`);
    }
    const next = { ...current, [key]: value };
    await writeFileAtomic(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
  });
  configWriteQueue = run.catch(() => undefined);
  return run;
}

/** 这个开关的值是从哪来的（面板要如实显示：文件里设的，还是环境变量压着的）。 */
export function flagSource(env: string, key: string): 'env' | 'file' | 'default' {
  if (process.env[env] === '1' || process.env[env] === '0') return 'env';
  if (typeof readConfig()[key] === 'boolean') return 'file';
  return 'default';
}
