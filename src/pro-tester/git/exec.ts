/**
 * 只读 git 执行：所有扫描与展开都经过这里。
 *
 * 纪律：这里只跑**只读**命令（`rev-parse` / `status` / `branch` / `log` / `show` / `diff --name-only`），
 * 不写任何东西。探测别人的仓库时改状态是不可接受的（`git status` 会刷新索引时间戳，
 * 这是 git 自己的行为，不是我们故意写的）。
 *
 * 每条命令都带 `-c core.quotePath=false`：git 默认把非 ASCII 路径输出成 C 引号串
 * （`"src/\346\226\207.md"`），拿它去 `existsSync` 必然落空——**改动的文件被静默丢掉**，
 * 范围看起来正常其实少了文件。关掉引号是最省事、也最不容易漏的一层。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** 同时在跑的只读 git 命令数（诊断/测试用：并发池应当 >1 且不超过上限）。 */
let activeGitReads = 0;
let peakGitReads = 0;
/** 等待名额的队列：名额在 `releaseSlot` 里**直接转交**，不还给池子（否则会有瞬时的超发）。 */
const waitingSlots: (() => void)[] = [];

/**
 * 全局并发上限：**所有** git 子进程一起数，不只是某一个循环。
 *
 * 为什么是全局而不是每个 mapPool 各自限流：`scanRepos` 会并发跑多个 `scanRepo`，而每个 `scanRepo`
 * 内部自己也有 3 条并发命令——两层各限 4 叠起来就是 16 个子进程（真发现 f_df50268f 关心的是"有界"）。
 * 数在这里，"同时在跑的 git 命令 ≤ 4"这条判据就只有一个答案，测试也钉得住。
 */
export const GIT_CONCURRENCY = 4;

async function acquireSlot(): Promise<void> {
  if (activeGitReads < GIT_CONCURRENCY) {
    activeGitReads += 1;
    return;
  }
  await new Promise<void>((resolve) => waitingSlots.push(resolve));
  // 名额已经由 `releaseSlot` 转交（`activeGitReads` 保持），这里不再自增。
}

function releaseSlot(): void {
  const next = waitingSlots.shift();
  if (next) {
    next(); // 直接把名额交给下一个等待者
    return;
  }
  activeGitReads -= 1;
}

/** 看一眼并发度（`active` 现在几条、`peak` 自上次 reset 以来的峰值）。 */
export function gitConcurrency(): { active: number; peak: number } {
  return { active: activeGitReads, peak: peakGitReads };
}

/** 测试用：把峰值压回当前值，好观察接下来一段的并发。 */
export function resetGitConcurrencyPeak(): void {
  peakGitReads = activeGitReads;
}

async function git(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024): Promise<string> {
  await acquireSlot();
  if (activeGitReads > peakGitReads) peakGitReads = activeGitReads;
  try {
    const { stdout } = await run('git', ['-c', 'core.quotePath=false', ...args], { cwd, maxBuffer, windowsHide: true });
    return stdout;
  } finally {
    releaseSlot();
  }
}

/**
 * 一个小并发池：互相独立的任务并发跑，但**有上限**。
 *
 * 为什么不是 `for (const x of xs) await f(x)`：仓库之间、选择之间没有共享状态，串行 await 只是把
 * 子进程启动延迟（每条约 20ms）累加起来（真发现 f_df50268f：12 个仓库上限下约 1s）。
 * 为什么不是无界 `Promise.all`：每条命令是一个子进程，一次放出去几十个会把机器打满——
 * 上限 4 与 `dispatch/pool.ts` 的口径一致。
 */
export async function mapPool<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await work(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/** 跑一条只读的 git 命令。 */
export async function gitRead(root: string, args: string[]): Promise<string> {
  return git(root, args);
}

/** 把 execFile 的错误压成一行：面板与报告要的是"为什么失败"，不是一坨栈。 */
export function message(error: unknown): string {
  if (error && typeof error === 'object') {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === 'string' && stderr.trim()) return stderr.trim().split('\n')[0]!;
    const text = (error as { message?: unknown }).message;
    if (typeof text === 'string') return text.split('\n')[0]!;
  }
  return String(error);
}
