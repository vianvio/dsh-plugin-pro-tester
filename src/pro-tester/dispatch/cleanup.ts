/**
 * 一批探针跑完之后的**收尾清理**（挂在 `pool.ts` 的批次收尾上）。
 *
 * 为什么单开一个文件：`pool.ts` 已经很满，而这段有自己的三条判断
 * （谁算"这次的"任务、清理请求怎么拼、什么情况下落时间线），挤在分派主流程里会把它撑成两件事。
 *
 * 时机是刻意的：**结果已经吸收进 run 之后**才清。中间文件（自校草稿）与探针会话记录要产出的东西
 * ——证据、发现、用例代码——此刻都在 run 里了，留下的是纯占用（判据与实现在
 * `domain/temp-files.ts` / `host/temp-clean.ts`）。
 */
import { describeCleanup } from '../domain/temp-files.js';
import type { Run, Task } from '../domain/types.js';
import { pushEvent } from '../persistence/mutations.js';
import type { DispatchDeps } from './seam.js';

/** 删掉这批成功探针留下的中间文件与探针会话记录；失败任务保留现场以便排查（清空时再一并删除）。 */
export async function cleanupAfterBatch(deps: DispatchDeps, run: Run, created: Task[]): Promise<void> {
  if (!deps.cleanup) return;
  // 探针会话 id 要从**当前**那份 run 上取：任务在跑的过程中才拿到 childId（`mutate` 是写 run 的唯一出口）。
  const settled = await deps.mutate((current) =>
    current.tasks.filter((task) => created.some((item) => item.id === task.id)),
  );
  const okIds = settled.filter((task) => task.state === 'ok').map((task) => task.childId).filter((id): id is string => Boolean(id));
  const failedCount = settled.filter((task) => task.state !== 'ok').length;
  if (failedCount > 0 && okIds.length === 0) return;
  const report = await deps.cleanup({
    runId: run.id,
    ...(run.scope.repo ? { scopeRepo: run.scope.repo } : {}),
    probeSessionIds: okIds,
    // 存在失败任务时保留 results/<runId> 草稿目录供复查，清空（pro-tester/clear）时再一并收干净。
    resultFiles: failedCount === 0,
    // **不动 `*.test.mjs`**：那是「跑用例」的真身——报告里归档的复现命令就指向它，删了那条命令
    // 就复跑不了（这与"证据要能照着跑"直接冲突）。真正的一次性中间文件是自校草稿。
    caseFiles: false,
  });
  // 什么都没动（没临时文件、会话记录也已不在）就不落事件：时间线是给"发生了什么"用的，不是打卡。
  if (!report.removed.length && !report.removedSessions.length && !report.errors.length) return;
  await deps.mutate((current) =>
    pushEvent(current, 'note', `收尾清理：${describeCleanup(report)}`, { bytes: report.bytes, errors: report.errors }),
  );
}
