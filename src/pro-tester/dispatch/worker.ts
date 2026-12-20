/**
 * 一条任务的执行：开子代理 → 等它回来 → 收结果 → 落状态。
 *
 * ## 为什么这里**一份 run/task 引用都不留**
 *
 * 分派是后台跑的，一个探针可能跑几分钟。这段时间里别人会动同一份 run——而且**探针自己就会**：
 * `tester_status` 每次都强制重读盘（`store.load(true)`），它会把 store 里的 Run 换成一个新对象。
 *
 * 我们要是还攥着旧对象往下改，就会变成"探针跑完了，状态写进了一份没人再读的孤儿对象"：
 *
 * * 面板与磁盘上永远是"跑着"（store 那份没被改过）；
 * * 跑完的发现、证据、命令数全丢；
 * * 连"探针挂了"这种如实结论也落不下来。
 *
 * 2026-10-02 的真事故就是这样：4 个探针里 1 个被桥接拒了（如实记下），
 * 另外 3 个跑了 4~5 分钟、结构化结果都交了，面板上却一直是"跑着"，0 条命令 0 条发现。
 * 时间线是硬的证据——探针在 22:32:38 调了一次 `tester_status`，而磁盘上那份 run 的最后一次
 * 变动停在 22:32:36（那三个任务的状态全在那之前）。
 *
 * 所以规矩只有一条：**每一次改动都按 id 落到 store 当前的那份 run 上**（`deps.mutate` → `store.mutate`，
 * 改完立刻落盘）。任务或 run 已经不在了（被清空、被重开了一次测试）就如实记一条日志，然后什么都不做
 * ——绝不把结果写进一份没人管的副本。
 */
import { reuseKeyOf, turnDraftPath } from '../domain/reuse.js';
import { isTaskActive } from '../domain/run.js';
import { taskDisplayName } from '../domain/task-name.js';
import { runViaReuse } from './reuse-run.js';
import { pushEvent, settleTask, startTask } from '../persistence/mutations.js';
import { absorbCheckResult, absorbChildResult, extractText } from './absorb.js';
import { CHECK_OUTPUT_SCHEMA } from './check.js';
import { collectDelivered, declaredResultFile, deliveredNote } from './delivery.js';
import { CHILD_OUTPUT_SCHEMA } from './prompt.js';
import { parseContractFile, salvageStructured } from './salvage.js';
import type { Run, Task } from '../domain/types.js';
import type { ChildSessionError, DispatchDeps } from './seam.js';

/** 改动长什么样：拿到的是 store **当前**那份 run 与它里面的这个任务。 */
type LiveChange = (run: Run, task: Task) => void;

/**
 * 把一次改动落到 store 当前那份 run 的这个任务上。
 *
 * 返回改动后的任务（接着要读它的发现数/命令数），或 `undefined`（这次 run/任务已经不在了）。
 * 落不下去也**不抛**：探针已经跑完的事实不该因为一次落盘失败而丢掉结论——日志里留一条，
 * 任务状态保持原样，比抛出去把整轮回收炸掉强。
 */
async function edit(deps: DispatchDeps, taskId: string, change: LiveChange): Promise<Task | undefined> {
  const expected = deps.run.id;
  try {
    return await deps.mutate((run) => {
      if (run.id !== expected) return undefined;
      const task = run.tasks.find((item) => item.id === taskId);
      if (!task) return undefined;
      change(run, task);
      return task;
    });
  } catch (error) {
    (deps.logWarn ?? deps.log)?.('这次改动没落上（run 已经不在了？）', { taskId, error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/** 建一个探针任务（并把它挂上事实证据）。run 不在了就返回 undefined（调用方如实拒绝，不抛）。 */
export async function createTask(deps: DispatchDeps, input: Parameters<typeof startTask>[1], facts: string[]): Promise<Task | undefined> {
  const expected = deps.run.id;
  try {
    return await deps.mutate((run) => {
      if (run.id !== expected) return undefined;
      const task = startTask(run, input);
      task.evidenceIds.push(...facts);
      return task;
    });
  } catch (error) {
    // store 里连 run 都没有了（被清空/被换掉）：不抛——调用方会如实说"这次测试被换掉了"。
    (deps.logWarn ?? deps.log)?.('建任务没落上（run 已经不在了？）', { label: input.label, error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/** 常规一次性探针总耗时硬上限（30 分钟）：给大仓库与深度思考模型留足收敛空间，同时防止无限空转。 */
export const DEFAULT_PROBE_TIMEOUT_MS = 30 * 60 * 1000;
/** 探针无进展空闲超时（10 分钟）：连续无会话事件即判定桥接或子代理卡死，立即释放并发槽位。 */
export const DEFAULT_PROBE_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TRANSIENT_RETRIES = 2;
const DEFAULT_TRANSIENT_RETRY_DELAY_MS = 2500;
const TRANSIENT_ERROR_CODES = new Set(['MESH_SEAT_OFFLINE', 'MESH_CONNECT_TIMEOUT', 'MESH_DISCONNECTED', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT']);

function isTransientChildError(error: ChildSessionError | undefined): boolean {
  if (!error) return false;
  if (error.code && TRANSIENT_ERROR_CODES.has(error.code)) return true;
  return /座席当前离线|连接中断|尚未就绪|ECONNREFUSED|ECONNRESET/i.test(error.message);
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** 跑一条任务：任何异常都变成任务的 `error`，绝不让一个探针拖垮别的。 */
export async function runOne(deps: DispatchDeps, task: Task, provider: string): Promise<void> {
  const { subagents } = deps;
  if (!subagents) return;
  let entered = false;
  const beforeStart = await edit(deps, task.id, (run, live) => {
    if (!isTaskActive(live)) return;
    if (deps.signal.aborted) {
      settleTask(run, live, { state: 'aborted', error: '任务已中止' });
      return;
    }
    live.state = 'running';
    entered = true;
  });
  if (!beforeStart || !entered) {
    if (beforeStart) copyTaskState(task, beforeStart);
    return;
  }
  let child: Awaited<ReturnType<NonNullable<DispatchDeps['subagents']>['start']>> | undefined;
  let untrack: (() => void) | undefined;
  let stopWatch: (() => void) | undefined;
  try {
    // **先试复用**（同 run 同方向重跑 / 同 run 同发现复核；判据在 domain/reuse.ts）：
    // 命中就投一条带 delta 的追问、读它写出来的结果文件；任何一步不成立都回落新起一个。
    const reuseKey = reuseKeyOf({
      runId: deps.run.id,
      ...(task.strategy ? { strategy: task.strategy } : {}),
      ...(task.checkOf ? { checkOf: task.checkOf } : {}),
      ...(task.checkOf ? { where: deps.run.findings.find((finding) => finding.id === task.checkOf)?.where } : {}),
    });
    if (reuseKey && !deps.signal.aborted) {
      const reused = await runViaReuse(deps, task, reuseKey);
      if (reused) {
        await edit(deps, task.id, (run, live) => {
          live.childId = reused.childId;
          const absorbed = live.checkOf ? absorbCheckResult(run, live, reused.structured) : absorbChildResult(run, live, reused.structured);
          settleTask(run, live, { state: 'ok', ...absorbed });
          if (deps.autoRunCases && absorbed.findingIds.length) {
            void deps.autoRunCases(run.id, absorbed.findingIds).catch((err) => {
              (deps.logWarn ?? deps.log)?.('自动执行探针用例失败（回收本身已完成）', { taskId: live.id, error: err instanceof Error ? err.message : String(err) });
            });
          }
          pushEvent(run, 'note', `任务「${live.label}」复用了上次的子代理（缓存命中；结果来自 ${reused.draftPath.split('/').slice(-1)[0]}）`);
        });
        return;
      }
    }
    // 走复用这条路时，新起也要起成**常驻可续话**的（否则下一次没东西可复用）。
    // 结果文件路径直接拼进首轮提示词里，避免起完再追发一整份重复 prompt（2× token）。
    if (!deps.signal.aborted && deps.reuse?.enabled && reuseKey && deps.reuse.startResident) {
      const draftPath = turnDraftPath(deps.run.id, `first-${task.label.slice(0, 24).replace(/[^\w\u4e00-\u9fff-]/g, '_')}-${Date.now().toString(36)}`);
      const since = Date.now();
      const firstPrompt = `${task.prompt}\n\n## 交回方式（这一版走常驻子代理）\n把最终 JSON **写到这个文件**：\`${draftPath}\`。**不要用 send_message 向父会话回话。**`;
      const resident = await deps.reuse.startResident({ provider, label: taskDisplayName(deps.run, task), text: firstPrompt, parent: deps.parent, signal: deps.signal });
      if (resident) {
        const residentTimeoutMs = deps.probeTimeoutMs && deps.probeTimeoutMs > 0 ? deps.probeTimeoutMs : DEFAULT_PROBE_TIMEOUT_MS;
        await edit(deps, task.id, (_run, live) => void (live.childId = resident.childId));
        // 停止会更换会话信号。迟到的句柄直接释放，不能用新信号等待旧任务。
        const draft = deps.signal.aborted ? undefined : await deps.reuse.awaitDraft(draftPath, since, residentTimeoutMs, deps.run);
        const parsed = draft?.trim() ? parseContractFile(draft, task.checkOf ? 'check' : 'probe') : undefined;
        if (parsed !== undefined && !deps.signal.aborted) {
          deps.reuse.keep(reuseKey.key, resident.childId, deps.parent);
        } else {
          await deps.reuse.drain?.(resident.childId, deps.parent);
        }
        await edit(deps, task.id, (run, live) => {
          const absorbed = parsed !== undefined ? (live.checkOf ? absorbCheckResult(run, live, parsed) : absorbChildResult(run, live, parsed)) : { findingIds: [] };
          if (parsed === undefined && !isTaskActive(live)) return;
          settleTask(run, live, {
            state: parsed !== undefined ? 'ok' : deps.signal.aborted ? 'aborted' : 'failed',
            ...absorbed,
            ...(parsed !== undefined ? {} : { error: deps.signal.aborted ? '任务已中止' : `常驻子代理没有按约定写出合法契约结果文件（${Math.round(residentTimeoutMs / 1000)} 秒内）` }),
          });
          if (parsed !== undefined && deps.autoRunCases && absorbed.findingIds.length) {
            void deps.autoRunCases(run.id, absorbed.findingIds).catch((err) => {
              (deps.logWarn ?? deps.log)?.('自动执行探针用例失败（回收本身已完成）', { taskId: live.id, error: err instanceof Error ? err.message : String(err) });
            });
          }
        });
        return;
      }
    }
    const timeoutMs = deps.probeTimeoutMs && deps.probeTimeoutMs > 0 ? deps.probeTimeoutMs : DEFAULT_PROBE_TIMEOUT_MS;
    const rawIdleMs = deps.probeIdleTimeoutMs && deps.probeIdleTimeoutMs > 0 ? deps.probeIdleTimeoutMs : DEFAULT_PROBE_IDLE_TIMEOUT_MS;
    const idleTimeoutMs = Math.min(rawIdleMs, timeoutMs);
    const retryBaseMs = deps.transientRetryDelayMs !== undefined && deps.transientRetryDelayMs >= 0 ? deps.transientRetryDelayMs : DEFAULT_TRANSIENT_RETRY_DELAY_MS;

    for (let attempt = 0; ; attempt += 1) {
      if (deps.signal.aborted) {
        await edit(deps, task.id, (run, live) => {
          if (isTaskActive(live)) settleTask(run, live, { state: 'aborted', error: '任务已中止' });
        });
        return;
      }
      // 复核任务走封闭契约（没有 findings 字段）；探针走发现契约。
      child = await subagents.start(provider, {
        // 名字由 domain 的判据给（`未命名的一次测试` 这类占位符不进名字，见 domain/task-name.ts）。
        label: taskDisplayName(deps.run, task),
        prompt: [{ type: 'text', text: task.prompt }],
        parent: deps.parent,
        signal: deps.signal,
        outputSchema: task.checkOf ? CHECK_OUTPUT_SCHEMA : CHILD_OUTPUT_SCHEMA,
      });
      // 立刻挂上活动与错误观察（抢在异步写盘之前，避免 500ms 内瞬态失败漏掉 `turn/end` 错误原因）。
      let activityEvents = 0;
      let childError: ChildSessionError | undefined;
      let onBeat: (() => void) | undefined;
      if (child.watchActivity) {
        try {
          stopWatch = child.watchActivity(
            () => { activityEvents += 1; onBeat?.(); },
            (err) => { childError = err; },
          );
        } catch (error) {
          (deps.logWarn ?? deps.log)?.('挂接子会话活动观测失败，退回总时长超时保护', {
            taskId: task.id,
            childId: String(child.id),
            attempt,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const childId = String(child.id);
      await edit(deps, task.id, (_run, live) => void (live.childId = childId));
      // 登记到"停止"开关上：用户点停止时要能把这个子代理**显式关掉**（不只是取消信号）。
      untrack = deps.trackChild?.(child);

      // 双层超时保护：活跃探针按总上限（默认 30 分钟）保底，真正无响应/桥接卡死按空闲上限（默认 10 分钟）早杀。
      const settledResult = await raceTimeout(child.result, {
        totalMs: timeoutMs,
        idleMs: idleTimeoutMs,
        hasWatcher: Boolean(stopWatch),
        bindBeat: (fn) => { onBeat = fn; },
        getActivityCount: () => activityEvents,
      });
      if (settledResult.timedOut) {
        // 超时前先抢救盘上已落盘的合法交付文件（探针可能已写完校验过，仅差最后一步收尾）。
        const salvagedDelivered = await collectDelivered(deps, task, undefined);
        if (salvagedDelivered && 'delivered' in salvagedDelivered) {
          const delivered = salvagedDelivered.delivered;
          await edit(deps, task.id, (run, live) => {
            const absorbed = live.checkOf ? absorbCheckResult(run, live, delivered.payload) : absorbChildResult(run, live, delivered.payload);
            settleTask(run, live, { state: 'ok', ...absorbed });
            if (deps.autoRunCases && absorbed.findingIds.length) {
              void deps.autoRunCases(run.id, absorbed.findingIds).catch((err) => {
                (deps.logWarn ?? deps.log)?.('自动执行探针用例失败（回收本身已完成）', { taskId: live.id, error: err instanceof Error ? err.message : String(err) });
              });
            }
            const why = settledResult.reason === 'idle'
              ? `连续 ${Math.round(idleTimeoutMs / 1000)} 秒无新事件`
              : `达到 ${Math.round(timeoutMs / 1000)} 秒总上限`;
            pushEvent(run, 'note', `任务「${live.label}」执行超时（${why}），但交付文件已落盘：已从 ${delivered.path} 抢救回收结果`, { task: live.id });
          });
          return;
        }
        const errorMsg = settledResult.reason === 'idle'
          ? `探针无响应超时（连续 ${Math.round(idleTimeoutMs / 1000)} 秒无新会话事件，累计观察到 ${settledResult.activityEvents} 次事件，已自动终止并释放子代理 ${childId}）。可在面板或 tester_dispatch 中单独重跑该方向。`
          : `探针执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒总上限仍未交回${settledResult.activityEvents > 0 ? `，期间观察到 ${settledResult.activityEvents} 次会话事件，说明仍在推进而非卡死` : ''}，已自动终止并释放子代理 ${childId}）。可收窄范围、在设置中开启「探针思考档位封顶」或在 .pro-tester/config.json 调大 probeTimeoutMs 后重跑。`;
        await edit(deps, task.id, (run, live) => settleTask(run, live, { state: 'failed', error: errorMsg }));
        return;
      }
      const result = settledResult.value;
      const text = extractText(result.output);
      // **交付优先级：文件 → 结构化回传 → 文本捞回**（判据与理由在 `dispatch/delivery.ts`）。
      const collected = await collectDelivered(deps, task, declaredResultFile(result.structured));
      const delivered = collected && 'delivered' in collected ? collected.delivered : undefined;
      const deliveredFailure = collected && 'failure' in collected ? collected.failure : undefined;
      const structured = delivered?.payload ?? result.structured;
      const salvaged = structured === undefined ? salvageStructured(text, task.checkOf ? 'check' : 'probe') : undefined;
      const recovered = structured ?? salvaged;

      // 重启后桥接座席刚上线前的瞬态离线（如 MESH_SEAT_OFFLINE）：退避重跑，避免 1 秒内连挂整批探针。
      if (recovered === undefined && !deps.signal.aborted && result.stopReason === 'error' && isTransientChildError(childError) && attempt < MAX_TRANSIENT_RETRIES) {
        const prev = child;
        child = undefined;
        stopWatch?.();
        stopWatch = undefined;
        untrack?.();
        untrack = undefined;
        try {
          await prev.dispose();
        } catch (error) {
          (deps.logWarn ?? deps.log)?.('瞬态重试前释放旧子代理失败（继续重试）', {
            taskId: task.id,
            childId: String(prev.id),
            attempt,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        const delayMs = retryBaseMs * (attempt + 1);
        await edit(deps, task.id, (run, live) =>
          pushEvent(run, 'note', `任务「${live.label}」遇到瞬态通道异常（${childError!.message}），${Math.max(1, Math.round(delayMs / 1000))} 秒后自动重试（第 ${attempt + 1}/${MAX_TRANSIENT_RETRIES} 次）`, {
            task: live.id,
            ...(childError?.code ? { code: childError.code } : {}),
          }),
        );
        await sleepAbortable(delayMs, deps.signal);
        continue;
      }

      await edit(deps, task.id, (run, live) => {
        if (recovered !== undefined) {
          const absorbed = live.checkOf ? absorbCheckResult(run, live, recovered) : absorbChildResult(run, live, recovered);
          settleTask(run, live, { state: 'ok', ...absorbed });
          if (deps.autoRunCases && absorbed.findingIds.length) {
            void deps.autoRunCases(run.id, absorbed.findingIds).catch((err) => {
              (deps.logWarn ?? deps.log)?.('自动执行探针用例失败（回收本身已完成）', { taskId: live.id, error: err instanceof Error ? err.message : String(err) });
            });
          }
          if (delivered) {
            pushEvent(run, 'note', deliveredNote(live.label, delivered), { task: live.id });
          } else if (salvaged) {
            pushEvent(run, 'note', `任务「${live.label}」的契约 JSON 是从它的文本输出里捞回来的（驱动没按契约交回：stopReason=${result.stopReason ?? 'unknown'}）——按捞到的结果回收，结论照旧由证据推。`, {
              task: live.id,
            });
          }
          return;
        }
        // 用户点击停止 / 父中止：DSH 正常 resolve 为 stopReason=aborted，应如实记为 aborted 而非 failed。
        if (deps.signal.aborted || result.stopReason === 'aborted') {
          if (isTaskActive(live)) settleTask(run, live, { state: 'aborted', error: '任务已中止' });
          return;
        }
        // 捕获到子会话底层错误（如座席离线、额度不足、请求拒收）：直接亮出真因，不再误导成"没按契约交回"。
        if (childError) {
          settleTask(run, live, {
            state: 'failed',
            error: `子代理执行出错：${childError.message}${childError.code ? `（${childError.code}）` : ''}${attempt > 0 ? `（自动重试 ${attempt} 次后仍失败）` : ''}（子会话 ${childId}）。`,
            ...(text ? { summary: text.slice(0, 400) } : {}),
          });
          return;
        }
        // 真的没有可回收的契约：把它的自由文本留成一句摘要，状态记 `failed`。
        settleTask(run, live, {
          state: 'failed',
          error: [
            result.diagnostic ?? `探针没有按契约回结构化结果（stopReason=${result.stopReason ?? 'unknown'}），它的文本里也没有可回收的契约 JSON。`,
            deliveredFailure ? `交付文件也没读到：${deliveredFailure}` : '',
            `它未必"没跑起来"——去子会话 ${childId} 看它最后做了什么。`,
            text ? `它最后说的是：「${text.slice(-400)}」` : '（它没有留下任何文本输出。）',
          ].join(''),
          ...(text ? { summary: text.slice(0, 400) } : {}),
        });
      });
      return;
    }
  } catch (error) {
    await edit(deps, task.id, (_run, live) => {
      if (deps.signal.aborted && !isTaskActive(live)) return;
      settleTask(_run, live, { state: deps.signal.aborted ? 'aborted' : 'failed', error: error instanceof Error ? error.message : String(error) });
    });
  } finally {
    try {
      stopWatch?.();
      untrack?.();
      await child?.dispose();
    } catch (error) {
      // dispose 失败没有补救动作：子代理已经不在我们的控制范围内。但**不能无声吞掉**：
      // 子会话没被释放可能是资源泄漏的线索，而且它与相邻分支的留痕纪律是同一条（真发现 f_4a29193f：
      // 同文件里别的失败都记了 deps.log，只有这两处零留痕——复核说明没写进 run 时也查不到痕迹）。
      (deps.logWarn ?? deps.log)?.('子代理 dispose 失败（没有补救动作，但如实留痕）', {
        taskId: task.id,
        childId: task.childId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const settled = await edit(deps, task.id, (run, live) =>
      pushEvent(run, 'verify', `任务「${live.label}」${live.state === 'ok' ? '完成' : '结束'}：${live.findingIds.length} 条发现 / ${live.commandsRun} 条命令`, {
        task: live.id,
        state: live.state,
      }),
    );
    // 任务**没跑成**（failed / aborted）走 warn：这是最常见的失败（探针没按契约交回、驱动报错），
    // 从前它与"完成"在诊断报告里同一个级别（真发现）。异常早退的那条路不在这里——它已经记过了。
    if (settled && settled.state !== 'ok') {
      (deps.logWarn ?? deps.log)?.('探针结束但没有跑成', { taskId: task.id, label: settled.label, state: settled.state, error: settled.error?.slice(0, 300) });
    }
    // 把最终状态抄回**调用方手里那份快照**：权威状态早就写进 store 了（上面每一次 edit），
    // 而 `dispatch({ wait: true })` 的回执读的是这份快照——期间有人重读盘、换过对象的话，快照会停在
    // "running"，回执就会对模型撒谎（真事故：回执说在跑，store 里已经 ok 且带 1 条发现）。
    if (settled) copyTaskState(task, settled);
  }
}

/** 抄最终状态（只抄会变的那几项）：回执给的是结局，不是分派当时的快照。 */
export function copyTaskState(target: Task, from: Task): void {
  target.state = from.state;
  target.findingIds = [...from.findingIds];
  target.commandsRun = from.commandsRun;
  if (from.endedAt !== undefined) target.endedAt = from.endedAt;
  if (from.summary !== undefined) target.summary = from.summary;
  if (from.error !== undefined) target.error = from.error;
  if (from.childId !== undefined) target.childId = from.childId;
}

type TimeoutOutcome<T> =
  | { timedOut: false; value: T }
  | { timedOut: true; reason: 'idle' | 'total'; activityEvents: number };

async function raceTimeout<T>(
  promise: Promise<T>,
  opts: { totalMs: number; idleMs: number; hasWatcher: boolean; bindBeat: (fn: (() => void) | undefined) => void; getActivityCount: () => number },
): Promise<TimeoutOutcome<T>> {
  let totalTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const cleanup = (): void => {
    done = true;
    opts.bindBeat(undefined);
    if (totalTimer !== undefined) clearTimeout(totalTimer);
    if (idleTimer !== undefined) clearTimeout(idleTimer);
  };
  try {
    return await new Promise<TimeoutOutcome<T>>((resolve, reject) => {
      const finish = (outcome: TimeoutOutcome<T>): void => {
        if (done) return;
        cleanup();
        resolve(outcome);
      };
      totalTimer = setTimeout(() => finish({ timedOut: true, reason: 'total', activityEvents: opts.getActivityCount() }), opts.totalMs);
      totalTimer.unref?.();
      if (opts.hasWatcher && opts.idleMs < opts.totalMs) {
        const armIdle = (): void => {
          if (done) return;
          if (idleTimer !== undefined) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => finish({ timedOut: true, reason: 'idle', activityEvents: opts.getActivityCount() }), opts.idleMs);
          idleTimer.unref?.();
        };
        opts.bindBeat(armIdle);
        armIdle();
      }
      promise.then(
        (value) => finish({ timedOut: false, value }),
        (error) => {
          if (done) return;
          cleanup();
          reject(error);
        },
      );
    });
  } finally {
    cleanup();
  }
}
