/**
 * **判据用例的现场**：装上插件（真 cordis + 真 ToolRuntime）→ 触发一次真实的常驻注册
 * （`registerVerifyJob` 会惰性起一个 60 秒的模块级扫帚，面板点「复核」走的就是它）→ 把插件树的
 * disposer 全跑掉 → **什么都不做**（不 process.exit、不清任何句柄）→ 看进程能不能自己退出。
 *
 * `PROBE_JOBS` 指到变异副本上就能做变异检验：
 *  * `mutants/verify-jobs-nounref.ts`：去掉 `unref?.()` → 进程应当被吊住（用例必须变红）；
 *  * `mutants/verify-jobs-stopped.ts`：补一个停止入口 → 必须回到"能自己退出"。
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mount } from './mount.js';

const h = await mount({ source: true });
// `PROBE_JOBS` 是相对仓库根给的相对路径：动态 import 的相对说明符是按**这个文件**解析的，
// 所以先转成绝对路径的 file URL（踩过一次：写 `./.pro-tester/...` 被解析到本文件旁边，ERR_MODULE_NOT_FOUND）。
const jobsSpec = process.env.PROBE_JOBS
  ? pathToFileURL(resolve(process.env.PROBE_JOBS)).href
  : '../../src/pro-tester/dispatch/verify-jobs.js';
const jobs = (await import(jobsSpec)) as {
  registerVerifyJob(runId: string, job: unknown): void;
  stopVerifySweeper?: () => void;
};
const now = Date.now();
jobs.registerVerifyJob('r1', { attempted: new Set(), launched: 0, lastDispatchAt: now, registeredAt: now });
console.log('已注册一轮复核槽位（模块级扫帚起来了）');

await h.fork.dispose();
if (process.env.PROBE_MODE === 'stopped') jobs.stopVerifySweeper?.();
console.log(`卸载完成: activeResources=${process.getActiveResourcesInfo().join(',')}`);
console.log('什么都不做，等进程自己退出');
