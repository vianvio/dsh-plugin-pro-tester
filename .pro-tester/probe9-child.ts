/**
 * 生命周期探针的子进程：装**真插件代码** → 跑**真事件** → 跑**真 disposer** → **什么都不做**。
 *
 * 父进程（`probe9-lifecycle.test.ts`）只做一件事：等它自己退出（不调 `process.exit`、不清任何句柄）。
 * 超时 = 事件循环里还有活句柄（现象本身）。
 *
 * 四种模式（父进程按名字起）：
 *  * `plugin-unload` —— 只卸载插件 fiber（开发期热重载 / 插件重装走的就是这条路）；
 *  * `host-shutdown` —— 再卸根 fiber（宿主 `createProcessShutdown(dispose)` 里 dispose 就是 `app.current?.fiber.dispose()`）；
 *  * `leak-ref`      —— 变异对照：注册一个**不释放、不 unref** 的常驻定时器（必须变红：不许退出）；
 *  * `leak-unref`    —— 变异对照：同一个定时器 `.unref()`（必须绿：`unref` 才是决定因素）。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { installFixLoop } from '../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';

const mode = process.argv[2] ?? 'host-shutdown';

// 真状态：真文件、真写队列（persistence/write-queue 用的是 setImmediate，也一起跑到）。
const store = new RunStore(join(mkdtempSync(join(tmpdir(), 'probe9-')), 'run.json'));
const run = createRun('生命周期探针', { paths: ['src'], repo: '/tmp/demo' });
run.findings.push({ id: 'f_a', title: '一条还没归宿的问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
run.fixLoop = startFixWatch({ at: Date.now() });
store.set(run);
await store.mutate(() => undefined);

let steered = 0;
const agent = { id: 's1', steer: () => { steered += 1; } };

const root = new Context();
const fiber = root.plugin({
  name: 'probe9-fix-loop',
  apply(ctx) {
    installFixLoop(ctx, {
      storeFor: () => store,
      agents: () => ({ get: () => agent }),
      log: () => undefined,
      logWarn: () => undefined,
      enabled: () => true,
    });
  },
});
await fiber;

// 真事件：这一轮要结束了（serial）→ 该催；用户又说话了（waterfall）→ 该解除。
await root.serial('agent/turn-stopping', { agent, signal: new AbortController().signal });
await root.waterfall('agent/pre-step', { agent, messages: [{ id: 'm2', role: 'user', source: { kind: 'user' } }] }, () => ({ kind: 'enter' }));
process.stdout.write(`STEERED=${steered} STATE=${store.current()?.fixLoop?.state}\n`);

// ① 插件卸载（宿主重载插件树跑的就是它）
await fiber.dispose();
// ② 宿主关机（根 fiber 一起卸，与宿主 createProcessShutdown 的 dispose 同一条路）
if (mode !== 'plugin-unload') await root.fiber.dispose?.();

if (mode === 'leak-ref') setInterval(() => undefined, 1000);
if (mode === 'leak-unref') setInterval(() => undefined, 1000).unref();

// 到此为止：不 process.exit、不清句柄、不 unref 任何东西。
