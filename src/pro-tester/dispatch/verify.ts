/**
 * 「校验完成情况」：把待检查清单**复核到底**——分批派，批完自动接下一批。
 *
 * 为什么不是"点一次派 6 条"：复核是子代理干的活，一次把几十条全铺出去会占满会话的回合席位；但把
 * "还剩多少"留给用户去数、再点一次，等于把一件已经决定要做的事拆成五次点击——真跑里就停在第一批，
 * 剩下的没人管（用户报的原话："只校验了一部分，还剩下很多没做就停下了"）。
 *
 * 所以规矩是：**分批只是资源节奏，不是交付节奏**。批与批之间自动接续，直到没有待检查项可派：
 *
 * * 每批最多 `CHECK_BATCH` 条，批内仍然并行（并发由池子管）；
 * * 一批**全部落定**后再派下一批——"落定"读的是 `dispatch()` 交出来的 `background`，不是猜时间；
 * * 同一个 run 只允许一轮校验在跑：第二次点击返回 `alreadyRunning`，不重复派（同一件事派两遍会占掉
 *   两倍席位、写出两份结论）；
 * * 一条只在这一轮里尝试一次：复核任务挂了的那条不会被无限重派，它**仍是待检查**，再点一次可以重试；
 * * 每一次停止都如实写进 run 的时间线（派不出去的原因、还剩几条、为什么停）——面板与报告读的是同一份
 *   run，不存在"点完就没了"。
 */
import { verifyTargets } from '../domain/checklist.js';
import { pushEvent } from '../persistence/mutations.js';
import { isTaskActive } from '../domain/run.js';
import { startProbes, type ProbeStartDeps } from './start.js';
import { registerVerifyJob, releaseVerifyJob, verifyJobFor, type VerifyJob } from './verify-jobs.js';

export { sweepVerifyJobs, VERIFY_JOB_MAX_AGE_MS, type VerifyJob } from './verify-jobs.js';

/** 一批最多派几条复核：子代理要占会话的回合席位，铺满只会撞"没有空闲回合"。 */
export const CHECK_BATCH = 6;

export interface VerifyInput {
  /** 要复核的发现 id；不给 = 当前全部待检查项。 */
  ids?: string[];
  /** 每批最多几条（默认 `CHECK_BATCH`）。 */
  batch?: number;
  /** 等所有批次跑完再返回（测试与"小批量想要结论"用）；默认第一批派出去就返回，其余后台接续。 */
  wait?: boolean;
  /**
   * 一轮校验"名存实亡"的判据：多久没派出过新批次、且没有任何在飞的复核任务，就放掉它（默认 30 秒）。
   *
   * 为什么需要：子代理**永远不回话**时，这一轮的循环会永远等在"这批落定"上——那份 run 从此被
   * `alreadyRunning` 扣住，再也点不动（真事故的形状：verify 的一轮校验没有任何释放者）。
   */
  staleAfterMs?: number;
}

export interface VerifyOutcome {
  /** 到这次调用返回时为止，派出去的批次数。 */
  batches: number;
  /** 到这次调用返回时为止，派出去的条目数。 */
  dispatched: number;
  /** 还没派出去的条目数：后台接续会把它跑到 0。 */
  remaining: number;
  /** 同一份 run 已经有一轮校验在跑：这次点击没有重复派。 */
  alreadyRunning?: boolean;
  /** 第一批就派不出去的原因（已如实记进时间线）。 */
  unavailable?: string;
  /** 要复核但找不到的发现 id。 */
  unknown?: string[];
}

/** 读**当前**那份 run：复核是分钟级的后台活，期间别人会重读盘，甚至重开一次测试。 */
async function liveRun(deps: ProbeStartDeps, runId: string) {
  await deps.store.load();
  const run = deps.store.current();
  return run && run.id === runId ? run : undefined;
}

/** 还没派出去的那些：待检查里，这一轮还没尝试过的（按 `requested` 收窄）。 */
function pendingIds(run: Awaited<ReturnType<typeof liveRun>>, job: VerifyJob): string[] {
  if (!run) return [];
  // **已经在飞的复核任务不再派第二遍**：上一轮被放掉时它那批可能还在跑（子代理不回话时就是永远"在跑"），
  // 那些条目由那条任务负责——这里跳过，释放过的那一轮就不会和新一轮撞在同一条发现上。
  const inFlight = new Set(run.tasks.filter((task) => task.checkOf && isTaskActive(task)).map((task) => task.checkOf!));
  // "该复核的"= 待检查 + 仍未修复（与面板那颗按钮同一份判据，见 `verifyTargets`）。
  return verifyTargets(run)
    .map((item) => item.finding.id)
    .filter((id) => !job.attempted.has(id) && !inFlight.has(id) && (!job.requested || job.requested.has(id)));
}

type Step =
  /** 没有可派的了：正常结束。 */
  | { kind: 'done' }
  /** 这一批派出去了，`settled` 是它全部落定的句柄。 */
  | { kind: 'dispatching'; settled: Promise<void> }
  /** 停下来了（run 被换掉 / 派不出去），原因要如实写出去。 */
  | { kind: 'stopped'; reason: string };

/**
 * 把这一轮该复核的都派出去。
 *
 * 默认（`wait: false`）第一批派完就返回，剩下的批在后台自动接续；`wait: true` 等到没有可派的为止
 * ——测试与小批量想直接拿结论时用它。
 */
export async function verifyChecks(deps: ProbeStartDeps, runId: string, input: VerifyInput = {}): Promise<VerifyOutcome> {
  const batchSize = Math.max(1, input.batch ?? CHECK_BATCH);
  const staleAfter = input.staleAfterMs ?? 30_000;

  const running = verifyJobFor(runId);
  if (running) {
    const run = await liveRun(deps, runId);
    // 这一轮真的还在动吗？判据只有一条：**刚派过一批**（`staleAfter` 之内）。"还有任务在飞"不算——
    // 子代理永远不回话时任务会一直 running，把它当"活着"就等于把这份 run 永久扣死（真发现 #9：
    // 文件头声称防住的"点了没反应"原样复现）。放掉 ≠ 取消：在飞的那几条由它们的任务负责，
    // `pendingIds` 会把它们跳过（不会重复派），所以提前放掉这一轮是安全的。
    if (running.launched === 0 || Date.now() - running.lastDispatchAt < staleAfter) {
      // 已经有一轮在跑：不重复派（否则同一批会派两遍），只把"还剩几条"如实回给对方。
      return { batches: 0, dispatched: 0, remaining: pendingIds(run, running).length, alreadyRunning: true };
    }
    // **名存实亡**：很久没派出新批次了（子代理永远不回话，循环还挂在那里）。把它放掉——
    // 不能因为一次"没回话"就把这份 run 永远扣在 alreadyRunning 上。先标记 `cancelled`（旧循环醒来后
    // 安静退出），再**只删自己那一格**：新一轮可能已经把它顶掉了，别把别人的槽位删了。
    running.cancelled = true;
    releaseVerifyJob(runId, running);
    try {
      await deps.store.mutate((current) => {
        if (current.id === runId) pushEvent(current, 'verify', '上一轮校验已经没有任何在飞的复核任务，但它的收尾没有回来（子代理没回话？）——已放掉它，这次点击重新开一轮。');
      });
    } catch (error) {
      // 记不上也要留痕：这正是"面板状态与真实状态分叉"的场景（同函数 `note` 的 catch 已经这么做）。
      // 从前这里只有一句注释"记不上就算了"，排查时最需要的恰好是这一行（真发现 f_4a29193f）。
      (deps.logWarn ?? deps.log)?.('放掉上一轮校验时，那条说明没落进 run', { runId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const job: VerifyJob = { attempted: new Set<string>(), launched: 0, lastDispatchAt: Date.now(), registeredAt: Date.now() };
  if (input.ids?.length) job.requested = new Set(input.ids);
  registerVerifyJob(runId, job);
  const unknown: string[] = [];
  let batches = 0;
  let dispatched = 0;

  /** 按当时的 run 记一条：run 被换掉了就什么都不写（绝不写进一份作废的副本）。 */
  const note = async (message: string, data?: Record<string, unknown>): Promise<void> => {
    try {
      await deps.store.mutate((current) => {
        if (current.id === runId) pushEvent(current, 'verify', message, data);
      });
    } catch (error) {
      (deps.logWarn ?? deps.log)?.('这条复核说明没落进 run', { message, error: error instanceof Error ? error.message : String(error) });
    }
  };

  /** 收尾说明：停在哪儿、为什么、还剩几条。 */
  const finish = async (reason: string | undefined): Promise<void> => {
    const run = await liveRun(deps, runId);
    const left = run ? verifyTargets(run).length : 0;
    if (reason) {
      await note(`复核没派完：${reason}（已派 ${dispatched} 条，还有 ${left} 条待检查）`);
      return;
    }
    if (left) await note(`复核派发结束：共 ${dispatched} 条（${batches} 批）；还有 ${left} 条仍是待检查（复核任务失败）——再点一次「校验完成情况」可以重试。`);
    else await note(`复核派发结束：共 ${dispatched} 条（${batches} 批），全部派出去了。`);
  };

  /** 派下一批。 */
  const step = async (): Promise<Step> => {
    if (job.cancelled) return { kind: 'done' }; // 被接手：这一轮到此为止（不写收尾）
    const run = await liveRun(deps, runId);
    if (!run) return { kind: 'stopped', reason: '这次测试已经被换掉或清空了。' };
    const open = pendingIds(run, job);
    if (!open.length) return { kind: 'done' };
    const batch = open.slice(0, batchSize);
    // 先记为"这一轮已经派过"：复核任务挂了的那条不会被自动重派（它仍是待检查，再点一次可以重试）。
    for (const id of batch) job.attempted.add(id);
    const result = await startProbes(deps, run, { checks: batch });
    if (result.unavailable) return { kind: 'stopped', reason: result.unavailable };
    for (const id of result.unknownChecks ?? []) unknown.push(id);
    batches += 1;
    job.launched += 1;
    job.lastDispatchAt = Date.now();
    dispatched += result.started.length;
    const rest = open.length - batch.length;
    await note(`复核分批：本批 ${result.started.length} 条已派出（累计 ${dispatched} 条${rest ? `，还有 ${rest} 条没派` : ''}）`, {
      batch: result.started.length,
      dispatched,
      rest,
      tasks: result.started.map((task) => task.taskId),
    });
    return result.background ? { kind: 'dispatching', settled: result.background } : { kind: 'done' };
  };

  // 第一批**同步**派：面板点完要当场知道成没成。
  // `step()` 抛了（store 落盘失败之类）就把这一轮注销掉——否则这份 run 以后每次点击都只回
  // alreadyRunning，等于永久卡死；异常本身照旧抛给调用方去如实显示。
  let first: Step;
  try {
    first = await step();
  } catch (error) {
    releaseVerifyJob(runId, job);
    throw error;
  }
  if (first.kind === 'stopped') {
    releaseVerifyJob(runId, job);
    await finish(first.reason);
    const run = await liveRun(deps, runId);
    return { batches: 0, dispatched: 0, remaining: pendingIds(run, job).length, unavailable: first.reason, ...(unknown.length ? { unknown } : {}) };
  }
  if (first.kind === 'done' && batches === 0) {
    releaseVerifyJob(runId, job);
    return { batches: 0, dispatched: 0, remaining: 0, ...(unknown.length ? { unknown } : {}) };
  }
  // 此刻算"还剩几条要派"：第一批已派、下一批还没开始（后台接续要先等第一批落定）。
  const remaining = pendingIds(await liveRun(deps, runId), job).length;

  // 后台接续：等这一批落定 → 再派下一批 → 直到没有可派的（或停下，原因写进时间线）。
  const continuation = (async (): Promise<void> => {
    let settled = first.kind === 'dispatching' ? first.settled : undefined;
    try {
      for (;;) {
        if (job.cancelled) return; // 被更新的一轮接手：不再派、也不写收尾
        if (settled) await settled;
        if (job.cancelled) return;
        const next = await step();
        if (next.kind === 'stopped') {
          await finish(next.reason);
          return;
        }
        if (next.kind === 'done') {
          await finish(undefined);
          return;
        }
        settled = next.settled;
      }
    } catch (error) {
      await finish(error instanceof Error ? error.message : String(error));
    } finally {
      releaseVerifyJob(runId, job); // 槽位可能是新一轮的了，别删别人的
    }
  })();

  if (input.wait) {
    // 等到底之后才谈"还剩几条"：wait 那条路要的是结局，不是第一批派完时的中间数。
    await continuation;
    return { batches, dispatched, remaining: pendingIds(await liveRun(deps, runId), job).length, ...(unknown.length ? { unknown } : {}) };
  }
  void continuation;
  return { batches, dispatched, remaining, ...(unknown.length ? { unknown } : {}) };
}
