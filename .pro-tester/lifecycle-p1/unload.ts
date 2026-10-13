/**
 * 卸载之后宿主里还剩什么：装插件 → 跑一次面板端点 → `fork.dispose()`（宿主卸载插件树时跑的就是它）
 * → 再看三个注册面与那条路由还活着没有。
 *
 * `PROBE_SRC=1` 时从源码装（`src/index.ts`，模块级状态与探针 import 的是同一份实例）。
 */
import { mount, post } from './mount.js';

const h = await mount({ source: process.env.PROBE_SRC === '1' });
const snap = (label: string) => {
  const tools = ['tester_report', 'tester_dispatch', 'tester_run'].filter((name) => h.tools.get(name) !== undefined);
  console.log(
    `${label} routes=[${[...h.routes.keys()].join(',')}] skills=[${[...h.skills.keys()].join(',')}] tools=${tools.length}/3 (${tools.join(',')})`,
  );
};

snap('装上后:');
const route = h.routes.get('/pro-tester');
if (route) {
  const answered = await post(route, 'pro-tester/state', {});
  console.log(`装上后: POST /pro-tester/pro-tester/state -> status=${answered.status} ok=${answered.body?.result?.ok}`);
}

await h.fork.dispose();
snap('卸载后:');

// 卸载之后那条路由（如果还在表里）是谁在应答？——旧闭包。这里直接调它，看它到底还应不应答。
const stale = h.routes.get('/pro-tester');
if (stale) {
  const answered = await post(stale, 'pro-tester/state', {});
  console.log(`卸载后: 旧路由仍然应答 -> status=${answered.status} ok=${answered.body?.result?.ok} ${answered.body?.result?.error?.message ?? ''}`);
} else {
  console.log('卸载后: 路由已摘掉（没人再应答）');
}
console.log('卸载后 activeResources =', process.getActiveResourcesInfo().join(',') || '(空)');

// 热重载/重装走的是同一条卸载路径：再装一次同一个插件，看它注册得上注册不上。
const again = h.root.plugin(h.plugin);
await again;
console.log(`重装后: routes=[${[...h.routes.keys()].join(',')}]（旧那条还在就是旧闭包在应答）`);
const served = h.routes.get('/pro-tester');
if (served) {
  const answered = await post(served, 'pro-tester/state', {});
  console.log(`重装后: POST 仍然 ok=${answered.body?.result?.ok}`);
}
await again.dispose();
