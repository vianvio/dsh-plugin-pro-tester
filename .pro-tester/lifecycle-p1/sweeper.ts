/**
 * 模块级的复核扫帚（`dispatch/verify-jobs.ts:55-65`）有没有人停它？
 *
 * 办法：在别的东西加载之前把 `setInterval`/`clearInterval` 换成带记账的版本，然后装上插件、
 * 触发一次真注册（`registerVerifyJob`，面板「复核」走的就是它），再卸载插件树，最后看：
 * 这个定时器是谁建的、有没有被 `clearInterval` 掉。
 *
 * `unref` 只解决"进程能不能退出"，解决不了"它停没停"——所以这里问的是后者。
 */
const created: unknown[] = [];
const cleared: unknown[] = [];
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
globalThis.setInterval = ((handler: () => void, ms?: number) => {
  const handle = realSetInterval(handler, ms);
  created.push(handle);
  return handle;
}) as unknown as typeof setInterval;
globalThis.clearInterval = ((handle?: unknown) => {
  cleared.push(handle);
  return realClearInterval(handle as Parameters<typeof clearInterval>[0]);
}) as unknown as typeof clearInterval;

const { mount } = await import('./mount.js');
const h = await mount({ source: true });
const before = created.length;

// 同 exit.ts：`PROBE_JOBS` 是相对仓库根的路径，先转成 file URL 再动态 import。
const { resolve } = await import('node:path');
const { pathToFileURL } = await import('node:url');
const jobsSpec = process.env.PROBE_JOBS
  ? pathToFileURL(resolve(process.env.PROBE_JOBS)).href
  : '../../src/pro-tester/dispatch/verify-jobs.js';
const jobs = (await import(jobsSpec)) as {
  registerVerifyJob(runId: string, job: unknown): void;
  stopVerifySweeper?: () => void;
};
const now = Date.now();
jobs.registerVerifyJob('r1', { attempted: new Set(), launched: 0, lastDispatchAt: now, registeredAt: now });
console.log(`注册复核槽位: 新建定时器 ${created.length - before} 个（累计 ${created.length}）`);

await h.fork.dispose();
if (process.env.PROBE_MODE === 'stopped') jobs.stopVerifySweeper?.();
console.log(`卸载后: created=${created.length} cleared=${cleared.length}`);
console.log(cleared.length >= created.length - before ? '扫帚已被停掉' : '扫帚没人停：卸载之后它还在（每 60 秒醒一次，直到这个进程结束）');
