/** 注册一轮复核槽位（这会在模块级起一个 60 秒的扫帚）→ 什么都不做，看进程能不能自己退出。 */
const mod = process.env.VERIFY_MODULE ?? '../../src/pro-tester/dispatch/verify-jobs.ts';
const { registerVerifyJob, verifyJobFor } = await import(new URL(mod, import.meta.url).href);
const now = Date.now();
registerVerifyJob('r_probe', { attempted: new Set(), launched: 0, lastDispatchAt: now, registeredAt: now });
console.log('registered =', verifyJobFor('r_probe') !== undefined, '| module =', mod);
