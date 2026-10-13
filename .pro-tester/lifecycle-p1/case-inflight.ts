/**
 * 跑用例的执行面：**发起一条真命令**（`case-io.ts` 的 `runCommand`：detached 进程组 + 自己的超时计时器），
 * 在它还在跑的时候卸载插件树（宿主关机/热重载走的就是这一步），然后**什么都不做**，看进程能不能自己退出。
 *
 * 对照（`PROBE_CMD=true`）：同一条路、同样的卸载，只是用例已经跑完——那时应当能干净退出。
 * 这一对照用来证明"吊住进程的是在飞的那次用例"，而不是别的什么东西。
 */
import { mount } from './mount.js';
import { caseIo } from '../../src/pro-tester/host/case-io.js';

const h = await mount({ source: true });
// 默认命令要满足两点：跑得比宿主关机久（120 秒），且**命令里带一个 marker**
// ——`bash -lc 'sleep 120 # marker'` 会被 bash 优化成 exec，marker 就没了（pkill 抓不到孤儿），
// 所以这里把 marker 当 argv 传给 node 进程本身。
const command = process.env.PROBE_CMD ?? "node -e 'setTimeout(() => {}, 120000)' p1-case-marker";
const started = Date.now();
const pending = caseIo.run(command, process.cwd(), { timeoutMs: 600_000 });
void pending.then((result) => console.log(`用例结束: exitCode=${result.exitCode} 用时=${Date.now() - started}ms`));
console.log(`发起用例: ${command} (timeoutMs=600000)`);

// 等 bash 真的起来，再走卸载那条路。
await new Promise((resolve) => setTimeout(resolve, 500));
await h.fork.dispose();
console.log(`卸载后: activeResources=${process.getActiveResourcesInfo().join(',')}`);
console.log('卸载后: 什么都不做（不 process.exit、不清句柄），等进程自己退出');
