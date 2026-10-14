/**
 * 「读交付文件」的**宿主侧适配器**：把 `analysis/result-file-io.ts` 那条机械事实接到
 * `dispatch/seam.ts` 的 `DispatchDeps.readResultFile` 上。
 *
 * 为什么单独一层：dispatch 层不许 import `node:`（架构守卫会红），所以读盘那一半必须由 host 注入；
 * 而 host 里**只许有装配**（真发现 f_29ae1256：判据长在装配层就没人拦得住它漂），所以这里只有一句转发，
 * 判据（哪个路径算数、陈旧怎么算、读哪几个锚）全在 analysis 那边。
 *
 * 锚给两个：**这次 run 的范围根**（探针就是照着它拿到相对路径的）与**进程目录**（探针与宿主同进程、
 * 同工作区）。两个都试不到才算没交付——判据在 `analysis/result-file-io.ts` 里写明了为什么。
 */
import { readResultFileNow, type ReadResultFileOutcome } from '../analysis/result-file-io.js';
import type { Run } from '../domain/types.js';

/** 读一个交付文件；`run` 只为拿相对路径的锚。 */
export async function readResultFileFor(run: Pick<Run, 'scope'>, input: { path: string; since: number }): Promise<ReadResultFileOutcome> {
  return readResultFileNow(input, run.scope.repo ? [run.scope.repo, process.cwd()] : [process.cwd()]);
}
