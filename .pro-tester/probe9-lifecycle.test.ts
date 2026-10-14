/**
 * 探针 9（**生命周期：常驻句柄与卸载**）——范围：未提交改动 / bd125188 / 44df82f7。
 *
 * 这个方向只问两件事：
 *  1. **进程能不能自己退出**：跑完全部 disposer 之后什么都不做，事件循环里还有没有活句柄；
 *  2. **卸载之后旧的东西还在不在应答**：旧的订阅、旧的状态，会不会被下一个实例接着用。
 *
 * 断言的是**正确行为**：跑失败 = 现象被抓住（那段输出就是证据）；跑通过 = 这条路径当前没问题。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { installFixLoop } from '../src/pro-tester/host/fix-loop.js';
import { startFixWatch, fixLoopLabel } from '../src/pro-tester/domain/fix-loop.js';
import { fixWatchSummary } from '../src/pro-tester/domain/fix-watch.js';
import { createRun, settleOrphans } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { watchHandlers } from '../src/pro-tester/panel-rpc/watch-handlers.js';
import type { Run } from '../src/pro-tester/domain/types.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const CHILD = join(here, 'probe9-child.ts');

/** 一份带清单的 run：一条没归宿的发现（监督要推的就是它）。 */
function runWithPending(): Run {
  const run = createRun('生命周期', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '一条还没归宿的问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  return run;
}

/** 起一个子进程做同样动作，父进程只等它自己退出。 */
async function childExit(mode: string, waitMs = 12_000): Promise<{ code: number | string; out: string }> {
  const proc = spawn(process.execPath, ['--import', 'tsx', CHILD, mode], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout.on('data', (chunk) => { out += String(chunk); });
  const code = await Promise.race([
    once(proc, 'exit').then(([value]) => value as number),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), waitMs)),
  ]);
  if (code === 'timeout') proc.kill('SIGKILL');
  return { code, out };
}

// ───────────────────────── ① 卸载之后，旧订阅不许还在应答 ─────────────────────────

test('插件卸载之后，修复监督的两条订阅都不再应答（旧实例不许接着 steer / 接着改状态）', async () => {
  const store = new RunStore(join(mkdtempSync(join(tmpdir(), 'probe9-a-')), 'run.json'));
  const run = runWithPending();
  run.fixLoop = startFixWatch({ at: Date.now() });
  store.set(run);
  const steered: string[] = [];
  const agent = { id: 's1', steer: () => void steered.push('x') };

  const root = new Context();
  const fiber = root.plugin({
    name: 'probe9-a',
    apply(ctx) {
      installFixLoop(ctx, {
        storeFor: () => store, agents: () => ({ get: () => agent }),
        log: () => undefined, logWarn: () => undefined, enabled: () => true,
      });
    },
  });
  await fiber;

  await root.serial('agent/turn-stopping', { agent, signal: new AbortController().signal });
  assert.equal(steered.length, 1, '装上的时候该催');
  assert.equal(store.current()!.fixLoop?.nudges, 1);

  await fiber.dispose();
  await root.serial('agent/turn-stopping', { agent, signal: new AbortController().signal });
  assert.equal(steered.length, 1, '插件卸载之后旧的 turn-stopping 订阅还在应答：旧实例继续 steer');
  assert.equal(store.current()!.fixLoop?.nudges, 1, '卸载之后旧的订阅还在改状态');

  // 第二条订阅（waterfall 的 agent/pre-step）：卸载之后不许再动状态。
  const before = store.current()!.fixLoop!.state;
  await root.waterfall('agent/pre-step', { agent, messages: [{ id: 'm9', role: 'user', source: { kind: 'user' } }] }, () => ({ kind: 'enter' }));
  assert.equal(store.current()!.fixLoop?.state, before, '插件卸载之后旧的 pre-step 订阅还在应答');
});

test('对照（变异检验）：同一个处理器注册在**根 ctx** 上时，插件卸载后仍在应答——上面那条断言不是空的', async () => {
  let calls = 0;
  const root = new Context();
  root.on('agent/turn-stopping', () => { calls += 1; });
  const rootFiber = root.plugin({ name: 'probe9-victim', apply() { /* 什么都不做 */ } });
  await rootFiber;
  await root.serial('agent/turn-stopping', {});
  await rootFiber.dispose();
  await root.serial('agent/turn-stopping', {});
  assert.equal(calls, 2, '注册在根 fiber 上的处理器不会随插件卸载消失——这正是本探针要抓的那种残留');
});

// ───────────────────── ② 跑完全部 disposer 之后，进程应该能自己退出 ─────────────────────

test('跑完 disposer 之后进程应该能自己退出（插件卸载 / 宿主关机两条路都必须绿）', async () => {
  for (const mode of ['plugin-unload', 'host-shutdown']) {
    const { code, out } = await childExit(mode);
    assert.match(out, /STEERED=1/, `${mode}：子进程没跑到真路径，这条用例不作数`);
    assert.notEqual(code, 'timeout', `${mode}：事件循环里还有活句柄——宿主进程退不出（孤儿）`);
    assert.equal(code, 0, `${mode}：非零退出 ${String(code)}`);
  }
});

test('变异对照：不释放、不 unref 的常驻定时器必须被这条用例抓住（不然它是空用例）', async () => {
  const leaked = await childExit('leak-ref', 8_000);
  assert.equal(leaked.code, 'timeout', '没释放也没 unref 的常驻句柄竟然退出了：这条用例测不出泄漏');
  const unreffed = await childExit('leak-unref', 8_000);
  assert.equal(unreffed.code, 0, 'unref 之后进程必须自己能退出（unref 的语义）');
});

// ───────────────── ③ 上一进程留下的「正在修」不许被新实例静默继承 ─────────────────

test('宿主重启：上一进程留下的 watching 必须在重启路径上被释放，不许被新实例当成自己的监督', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe9-e-'));
  const path = join(dir, 'run.json');
  // 上一进程：三天前点了「开始修复」，然后就再也没有终点（bd125188 之后没有上限、没有"没进展"）
  const before = new RunStore(path);
  const run = runWithPending();
  run.fixLoop = { ...startFixWatch({ at: Date.now() - 3 * 24 * 3600_000 }), nudges: 7 };
  before.set(run);
  await before.mutate(() => undefined);

  // 新进程的启动路径：照 `host/install.ts` 的装配（`cleanLeftovers(settleOrphans)`）逐字走一遍。
  const after = new RunStore(path);
  await after.cleanLeftovers((loaded) => settleOrphans(loaded));
  await after.load();
  const revived = after.current()!;
  assert.equal(revived.fixLoop?.state, 'watching', '前提：这份 run 上确实写着上一进程的 watching');

  // 正确行为：监督的存活范围是**产生它的那个进程**。新进程要么明确重新武装（有痕迹），要么把它归一化成
  // 「上一个宿主进程已经退出，监督没有恢复」——不能原样继承：
  // 继承的后果是这条会话此后每一轮结束都会被 steer（没有上限），而用户看到的永远是「修复中」。
  const summary = fixWatchSummary(revived);
  assert.notEqual(summary?.state, 'watching', '宿主重启后旧监督被原样继承：新实例会接着无限 steer，状态栏永远显示「修复中」');
});

test('开关关掉（fixLoop=false）时，状态栏不该继续说「修复中」——那时没有任何东西在盯', async () => {
  const store = new RunStore(join(mkdtempSync(join(tmpdir(), 'probe9-f-')), 'run.json'));
  const run = runWithPending();
  run.fixLoop = startFixWatch({ at: Date.now() });
  store.set(run);

  const previous = process.env.DSH_PRO_TESTER_FIX_LOOP;
  process.env.DSH_PRO_TESTER_FIX_LOOP = '0';
  try {
    const summary = (await watchHandlers['pro-tester/watch']!({ sessionId: 's' } as never, {
      storeFor: () => store, subagents: undefined, resolveParent: () => undefined,
      webRecipe: async () => ({ ok: false, reason: 'x' }), log: () => undefined, logWarn: () => undefined,
    } as never)) as { state?: string } | null;
    assert.notEqual(summary?.state, 'watching', '开关关了、宿主侧早就不动手了，状态栏却还挂着「修复中」：这个注册没有释放路径');
  } finally {
    if (previous === undefined) delete process.env.DSH_PRO_TESTER_FIX_LOOP;
    else process.env.DSH_PRO_TESTER_FIX_LOOP = previous;
  }
});

// ───────────────── ④ 老版本写下的停止原因（新实例读旧文件）不许渲染成 undefined ─────────────────

test('升级后读旧 run 文件：已经被删掉的停止原因不许渲染成「修复已停：undefined」', () => {
  const run = runWithPending();
  // 44df82f7 写过 `no-progress` / `nudge-limit`，更早还写过 `manual`；bd125188 把它们从类型里删了。
  // 但这些字符串还躺在上一版本写下的 run 文件里（读盘时 `normalizeFixLoop` 只查 `typeof === 'string'`）。
  run.fixLoop = { state: 'stopped', watchingSince: 1, nudges: 7, stopReason: 'no-progress' as never, note: '还剩 2 条，等你手动处理' };
  const label = fixLoopLabel(run) ?? '';
  assert.doesNotMatch(label, /undefined/, `面板那一行渲染出了代码：${label}`);
  assert.match(label, /还剩 2 条/, '旧原因读不出来时至少要用 note 兜底');
});
