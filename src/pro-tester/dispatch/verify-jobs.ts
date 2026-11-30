/**
 * 复核**轮次的槽位**：每个 run 同时在跑的那一轮校验，以及槽位的释放。
 *
 * 从 `dispatch/verify.ts` 拆出来（文件预算 500 行，但轮次槽位是一件事，混在分批逻辑里读不清）。所有权规则是这里唯一的难点：
 *
 * * 同一份 run 只允许一轮在跑（第二次点击如实回 `alreadyRunning`，不重复派）；
 * * 被放掉的那一轮标记 `cancelled`：它醒来后安静退出，**不许**复活、也不许删掉接手者的槽位
 *   （真发现 #3：槽位没有所有者时，两个写者谁也说不清算谁的）；
 * * 正常路径都由业务事件释放，另外还有一条**时间驱动的兜底**（`VERIFY_JOB_MAX_AGE_MS`）：
 *   子代理永远不回话时，`finally` 永远等不到 `await settled`，槽位会一直留下——
 *   从前只有"对同一个 runId 再点一次"才会清（真发现 f_8c5738c0）。
 */

/** 这一轮校验：哪些条目已经派过（不再重派）、要不要收窄范围，以及"它还在动吗"的两个读数。 */
export interface VerifyJob {
  attempted: Set<string>;
  requested?: Set<string>;
  /** 已经派出过几批：0 表示这一轮刚注册、还没派（那一刻不能当它"名存实亡"）。 */
  launched: number;
  /** 上一次派出批次的时刻：据此判断"很久没有新动作了"。 */
  lastDispatchAt: number;
  /**
   * 这一轮**被放掉了**（有更新的一轮接手）：循环见到它就安静退出——不再派新的批次，也不写收尾。
   *
   * 没有这个标记时的事故（真发现 #3）：被放掉的第 1 轮在它那条"等这批落定"上醒来后继续 step()，
   * 把新一轮已经派过的条目又派了一遍（同一条发现两个复核任务同时在跑），它的 finally 还会按同一个 key
   * 删掉**新一轮**的槽位——槽位没有所有者，两个写者谁也说不清算谁的。
   */
  cancelled?: boolean;
  /** 注册时刻：定时兜底用它算"这一格活了多久"（`VERIFY_JOB_MAX_AGE_MS`）。 */
  registeredAt: number;
}

/** 每个 run 同时在跑的那一轮校验。同一份 run 不重复派——第二次点击只是"知道它还在跑"。 */
const jobs = new Map<string, VerifyJob>();

/**
 * 槽位的**最大存活时间**：一轮校验从注册起最多占这么久，超了由定时兜底释放。
 *
 * 为什么需要（真发现 f_8c5738c0，仅静态）：正常路径都由业务事件释放（名存实亡、首批异常、continuation
 * 的 finally），但 finally 要等 `await settled` 醒来——子代理**永远不回话**时它永远不醒，槽位会一直
 * 留在 Map 里，直到有人对同一个 runId 再点一次校验。这里给它一个时间驱动的释放者。
 */
export const VERIFY_JOB_MAX_AGE_MS = 2 * 60 * 60_000;

/**
 * "很久没有新动作"的判据（后台兜底用）：常规的 `staleAfterMs`（默认 30 秒）是**点击时**的判据，
 * 后台扫描不能这么激进——一批复核子代理跑十分钟是正常的。这里只在十分钟没有派出新批次时才当它卡死。
 */
export const VERIFY_JOB_IDLE_MS = 10 * 60_000;

/** 定时兜底的扫描间隔（与上面的上限一起用；测试直接调 `sweepVerifyJobs`）。 */
const VERIFY_SWEEP_EVERY_MS = 60_000;

let sweeper: ReturnType<typeof setInterval> | undefined;

/** 惰性起一个 unref 的定时器：不拖着宿主进程退出。 */
function ensureSweeper(): void {
  if (sweeper) return;
  sweeper = setInterval(() => {
    sweepVerifyJobs();
  }, VERIFY_SWEEP_EVERY_MS);
  // `unref` 在测试替身里可能不存在：有就调，没有也不影响语义。
  (sweeper as { unref?: () => void }).unref?.();
}

/** 读这个 run 当前那一轮（没有就是 `undefined`）。 */
export function verifyJobFor(runId: string): VerifyJob | undefined {
  return jobs.get(runId);
}

/** 注册一轮新校验（并确保定时兜底在跑）。 */
export function registerVerifyJob(runId: string, job: VerifyJob): void {
  jobs.set(runId, job);
  ensureSweeper();
}

/** 停掉后台清道夫定时器（无活跃槽位或插件卸载时调用，防止空转与热重载泄漏）。 */
export function stopVerifySweeper(): void {
  if (!sweeper) return;
  clearInterval(sweeper);
  sweeper = undefined;
}

/** 释放槽位。给了 `job` 就**只删自己那一格**：新一轮可能已经把它顶掉了，别把别人的槽位删了。 */
export function releaseVerifyJob(runId: string, job?: VerifyJob): void {
  if (job && jobs.get(runId) !== job) return;
  jobs.delete(runId);
  if (jobs.size === 0) stopVerifySweeper();
}

/** 急停时取消并释放某个 run 的复核槽位（旧 continuation 醒来见到 `cancelled` 立即安静退出）。 */
export function cancelVerifyJob(runId: string): boolean {
  const job = jobs.get(runId);
  if (!job) return false;
  job.cancelled = true;
  jobs.delete(runId);
  if (jobs.size === 0) stopVerifySweeper();
  return true;
}

/** 插件卸载时取消全部活跃复核轮次并停止 sweeper。 */
export function cancelAllVerifyJobs(): number {
  const count = jobs.size;
  for (const job of jobs.values()) job.cancelled = true;
  jobs.clear();
  stopVerifySweeper();
  return count;
}

/**
 * 释放超龄的槽位（返回被释放的 runId）。被释放的那一轮标记 `cancelled`：它醒来后安静退出，
 * 不会复活、也不会删掉接手者的槽位。
 */
export function sweepVerifyJobs(maxAgeMs = VERIFY_JOB_MAX_AGE_MS, now = Date.now(), idleMs = VERIFY_JOB_IDLE_MS): string[] {
  const removed: string[] = [];
  for (const [runId, job] of jobs) {
    // 两条判据：**很久没有新批次**（卡死在"等这批落定"上），或**活得超过上限**（最大存活时间）。
    const idle = now - job.lastDispatchAt >= idleMs;
    const tooOld = now - job.registeredAt >= maxAgeMs;
    if (!idle && !tooOld) continue;
    job.cancelled = true;
    jobs.delete(runId);
    removed.push(runId);
  }
  if (jobs.size === 0) stopVerifySweeper();
  return removed;
}
