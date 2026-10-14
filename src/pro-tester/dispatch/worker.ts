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
import { taskDisplayName } from '../domain/task-name.js';
import { runViaReuse } from './reuse-run.js';
import { pushEvent, settleTask, startTask } from '../persistence/mutations.js';
import { absorbCheckResult, absorbChildResult, extractText } from './absorb.js';
import { CHECK_OUTPUT_SCHEMA } from './check.js';
import { collectDelivered, declaredResultFile, deliveredNote } from './delivery.js';
import { CHILD_OUTPUT_SCHEMA } from './prompt.js';
import { salvageStructured } from './salvage.js';
import type { Run, Task } from '../domain/types.js';
import type { DispatchDeps } from './seam.js';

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

/** 跑一条任务：任何异常都变成任务的 `error`，绝不让一个探针拖垮别的。 */
export async function runOne(deps: DispatchDeps, task: Task, provider: string): Promise<void> {
  const { subagents } = deps;
  if (!subagents) return;
  if (!(await edit(deps, task.id, (_run, live) => void (live.state = 'running')))) return;
  let child: Awaited<ReturnType<NonNullable<DispatchDeps['subagents']>['start']>> | undefined;
  let untrack: (() => void) | undefined;
  try {
    // **先试复用**（同 run 同方向重跑 / 同 run 同发现复核；判据在 domain/reuse.ts）：
    // 命中就投一条带 delta 的追问、读它写出来的结果文件；任何一步不成立都回落新起一个。
    const reuseKey = reuseKeyOf({
      runId: deps.run.id,
      ...(task.strategy ? { strategy: task.strategy } : {}),
      ...(task.checkOf ? { checkOf: task.checkOf } : {}),
      ...(task.checkOf ? { where: deps.run.findings.find((finding) => finding.id === task.checkOf)?.where } : {}),
    });
    if (reuseKey) {
      const reused = await runViaReuse(deps, task, reuseKey);
      if (reused) {
        await edit(deps, task.id, (run, live) => {
          void run;
          live.childId = reused.childId;
          const absorbed = live.checkOf ? absorbCheckResult(run, live, reused.structured) : absorbChildResult(run, live, reused.structured);
          settleTask(run, live, { state: 'ok', ...absorbed });
          pushEvent(run, 'note', `任务「${live.label}」复用了上次的子代理（缓存命中；结果来自 ${reused.draftPath.split('/').slice(-1)[0]}）`);
        });
        return;
      }
    }
    // 走复用这条路时，新起也要起成**常驻可续话**的（否则下一次没东西可复用）。
    const resident = deps.reuse?.enabled && reuseKey ? await deps.reuse.startResident?.({ provider, label: taskDisplayName(deps.run, task), text: task.prompt, parent: deps.parent, signal: deps.signal }) : undefined;
    if (resident) {
      await edit(deps, task.id, (_run, live) => void (live.childId = resident.childId));
      if (reuseKey) deps.reuse?.keep(reuseKey.key, resident.childId, deps.parent);
      // 常驻孩子没有 result 句柄：它的结论同样从结果文件里取（正文里已写清写到哪）。
      const draftPath = turnDraftPath(deps.run.id, `first-${task.label.slice(0, 24).replace(/[^\w\u4e00-\u9fff-]/g, '_')}-${Date.now().toString(36)}`);
      const since = Date.now();
      await deps.reuse?.followup(resident.childId, `${task.prompt}\n\n## 交回方式（这一版走常驻子代理）\n把最终 JSON **写到这个文件**：\`${draftPath}\`。**不要用 send_message 向父会话回话。**`);
      const draft = await deps.reuse?.awaitDraft(draftPath, since, 8 * 60 * 1000);
      const parsed = draft?.trim() ? salvageStructured(draft, task.checkOf ? 'check' : 'probe') ?? safeJson(draft) : undefined;
      await edit(deps, task.id, (run, live) => {
        const absorbed = parsed ? (live.checkOf ? absorbCheckResult(run, live, parsed) : absorbChildResult(run, live, parsed)) : { findingIds: [] };
        settleTask(run, live, { state: parsed ? 'ok' : 'failed', ...absorbed, ...(parsed ? {} : { error: '常驻子代理没有按约定写出结果文件（8 分钟内）' }) });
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
    // 子代理会话 id 记在任务上：它挂了的时候，"去看它自己的日志"要指得出来（模型/桥接拒绝、
    // 额度不足这类原因只写在它那边）。
    const childId = String(child.id);
    await edit(deps, task.id, (_run, live) => void (live.childId = childId));
    // 登记到"停止"开关上：用户点停止时要能把这个子代理**显式关掉**（不只是取消信号）。
    untrack = deps.trackChild?.(child);

    const result = await child.result;
    const text = extractText(result.output);
    // **交付优先级：文件 → 结构化回传 → 文本捞回**（判据与理由在 `dispatch/delivery.ts`）。
    const collected = await collectDelivered(deps, task, declaredResultFile(result.structured));
    const delivered = collected && 'delivered' in collected ? collected.delivered : undefined;
    const deliveredFailure = collected && 'failure' in collected ? collected.failure : undefined;
    const structured = delivered?.payload ?? result.structured;
    // 驱动没给结构化结果时，从它的**文本**里把契约捞回来：跑了六分钟的探针不该因为结算方式不同
    // 就被记成"没回契约、0 条发现"（真事故：契约 JSON 明明就在它的输出里）。
    // 顺序就是优先级：**文件 → 参数 → 文本**，前一条没有才轮到下一条。
    const salvaged = structured === undefined ? salvageStructured(text, task.checkOf ? 'check' : 'probe') : undefined;
    const recovered = structured ?? salvaged;
    await edit(deps, task.id, (run, live) => {
      if (recovered !== undefined) {
        const absorbed = live.checkOf ? absorbCheckResult(run, live, recovered) : absorbChildResult(run, live, recovered);
        settleTask(run, live, { state: 'ok', ...absorbed });
        // 探针产出的用例**自动进治理清单**（探测只用/新增，整合与淘汰归治理）——见 host/finding-cases.ts。
        // 这一步失败不影响这次回收的结论（回收已经成功），只如实留一行。
        if (deps.registerCases && absorbed.findingIds.length) {
          void deps.registerCases(run, absorbed.findingIds).then((report) => {
            if (report.errors.length) (deps.logWarn ?? deps.log)?.('探针用例没能进治理清单（回收本身已完成）', { taskId: live.id, errors: report.errors });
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
  } catch (error) {
    await edit(deps, task.id, (_run, live) =>
      settleTask(_run, live, { state: deps.signal.aborted ? 'aborted' : 'failed', error: error instanceof Error ? error.message : String(error) }),
    );
  } finally {
    try {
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
function copyTaskState(target: Task, from: Task): void {
  target.state = from.state;
  target.findingIds = [...from.findingIds];
  target.commandsRun = from.commandsRun;
  if (from.endedAt !== undefined) target.endedAt = from.endedAt;
  if (from.summary !== undefined) target.summary = from.summary;
  if (from.error !== undefined) target.error = from.error;
  if (from.childId !== undefined) target.childId = from.childId;
}

/** 常驻孩子那条路读的是结果文件本身：纯 JSON 就用它，否则交给 `salvageStructured`（与探针同一套判据）。 */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

