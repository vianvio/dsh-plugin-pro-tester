/**
 * 「报告交付」在 run 上留下的状态：**报告落在哪**（`reportPath`）与**那份是哪一刻写的**
 * （`reportWrittenAt`），以及"出过报告"这件事（`reportAt` → 阶段推到 `done`）。
 *
 * 从 `mutations.ts` 拆出来（单文件预算 260 行），也是因为这三个字段的**写入口只有两个、语义必须分清**：
 *
 * * `markReported`：**这条入口出报告**（`tester_report`）——记落点、记时间、推阶段；
 * * `rememberReport`：**只记落点**（面板「复制报告」）——落盘了，但没把报告交给模型，
 *   阶段因此不动（`phaseFor` 是按 `reportAt` 推阶段的，推了却不在时间线留痕，过程页就解释不了那次变化）。
 *
 * 两条不变量（真发现换来的，别改回去）：
 *
 * 1. **抬头那份时间与记下来的是同一个值**：`reportWrittenAt` 是报告抬头"生成时间"的唯一来源，
 *    调用方把时刻取一次传进来（`at`）。两处各取一次 `Date.now()`，盘上那份就与 `renderReport(run)` 不等、
 *    第二次点「复制报告」永远算"内容变了"；
 * 2. **老 run 也要补时间**：早期版本只写 `reportAt`，磁盘上那些 run 都没有 `reportWrittenAt`——
 *    只记落点的那条路必须把它补上，否则那份 run 的渲染永远退回"现取现在"，永不收敛。
 */
import { syncPhase } from '../domain/run.js';
import type { Run } from '../domain/types.js';

/**
 * 报告生成过：阶段因此能推到 `done`（否则阶段条永远停在分派），并把**报告文件落在哪**记下来。
 *
 * 路径必须记在 run 上（不是每次现算）：进对话的只有这个路径，`tester_status` 与「开始修复」的工单都读它；
 * 范围根换了而路径跟着变，模型就会去读一个不存在的文件。
 *
 * `refreshed` 说这次**真的重写了一份新报告**（内容变了）：`reportAt` 与 `reportWrittenAt` 只在这时前进
 * ——"报告是哪一刻生成的"要指向它真正被写出来的那一次；内容没变时两者都不动，
 * 同一份 run 的两次渲染因此逐字节相同（"内容没变就不重写"才成立）。
 */
export function markReported(run: Run, reportPath?: string, refreshed = true, at = Date.now()): Run {
  if (refreshed || run.reportAt === undefined) run.reportAt = at;
  if (refreshed || run.reportWrittenAt === undefined) run.reportWrittenAt = at;
  if (reportPath) run.reportPath = reportPath;
  return syncPhase(run);
}

/**
 * **只记落点**（面板「复制报告」那条路）：报告文件写出来了，把它记回 run，但**不碰阶段**。
 *
 * 为什么不复用 `markReported`：那是"报告生成过"的语义。面板点一下「复制报告」并没有把报告交给模型，
 * 阶段不该走到"完成"——那条路没有回执、也不在时间线里留痕（真发现：一次点击把 `verify` 推成 `done`，
 * 而过程页里那一笔「生成了报告」是 0 条）。
 */
export function rememberReport(run: Run, reportPath: string, at = Date.now()): Run {
  run.reportPath = reportPath;
  // 老 run（只有 `reportAt`）在这里补上 `reportWrittenAt`：见文件头第 2 条不变量。
  if (run.reportWrittenAt === undefined) run.reportWrittenAt = at;
  return run;
}
