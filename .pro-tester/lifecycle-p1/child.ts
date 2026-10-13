/**
 * 在飞的子代理（探针）：装上插件 → 用面板/派发那条路登记的同一个函数登记一个子代理 → 卸载插件
 * → 看这个句柄有没有人释放。
 *
 * `host/run-control.ts` 的 `trackChild` 就是真实登记点：`dispatch/worker.ts:98` 登记、
 * `worker.ts:141`（finally）注销；面板/工具那条路把 `trackChild` 一路注入进去
 * （`host/install.ts:112` → `panel-rpc/panel-deps.ts` / `tools/dispatch.ts:69` → `dispatch/start.ts:76`）。
 *
 * 源码装（`PROBE_SRC`）保证这里 import 的 `run-control` 与插件内部用的是**同一份模块实例**。
 */
import { mount } from './mount.js';
import { liveChildren, signalFor, trackChild } from '../../src/pro-tester/host/run-control.js';

const h = await mount({ source: true });
let disposed = 0;
const child = {
  dispose: async () => {
    disposed += 1;
  },
};
const untrack = trackChild('s1', child);
console.log(`装上后: liveChildren=${liveChildren('s1')} disposed=${disposed} signal.aborted=${signalFor('s1').aborted}`);

// 不调 untrack()（任务还在飞），直接卸载插件树——宿主热重载/关机时走的就是这一步。
await h.fork.dispose();
console.log(`卸载后: liveChildren=${liveChildren('s1')} disposed=${disposed} signal.aborted=${signalFor('s1').aborted}`);
untrack();
