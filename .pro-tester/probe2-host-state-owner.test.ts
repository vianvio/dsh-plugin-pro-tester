/**
 * 探针用例（发现 D）：宿主把 domain 的职责又实现了一遍——包括**自己造一个「正在盯」的状态**。
 *
 * `domain/fix-loop.ts` 的文件头写着硬约束 #1：「只有武装过才拦（`startFixWatch` 只在「开始修复」成功
 * 投递之后调用；没武装的 run 一律 stop）」。但宿主在看到 `current.fixLoop` 缺失时会**就地补一个
 * `{state:'watching'}`**——于是"正在盯"这份状态有了第二个生产者。
 *
 * 断言的是**正确行为**：监督状态的产生只能由 domain 的工厂负责。跑失败 = 现象被抓住。
 * （说明：这条分支是防守性的，日常路径要求 `found.run` 与 store 里那份是同一个对象；
 *   本用例把这条分支单独打出来看它写出什么，不代表它每天都会被走到。）
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installFixLoop } from '../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import type { Run } from '../src/pro-tester/domain/types.js';

process.env.MESH_PRO_TESTER_HOME = mkdtempSync(join(tmpdir(), 'probe2-host-state-'));

function armedRun(): Run {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  return run;
}

test('写回时这份 run 上已经没有 fixLoop 了，宿主不许就地补一个「正在盯」', async () => {
  const armed = armedRun();
  // 替身 store：读回的那份是「正在盯」，但写回那一刻盘上那份已经没有 fixLoop（被别处换掉了）。
  let live: Run = { ...armed, fixLoop: undefined };
  const store = {
    load: async () => live,
    current: () => armed, // 判定时看到的是武装过的那份（watchingFixLoop 为真）
    mutate: async (change: (run: Run) => unknown) => {
      live = { ...live, fixLoop: undefined } as Run;
      const result = change(live);
      return result;
    },
  };
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;
  const agent = { id: 's', steer: () => undefined };
  installFixLoop(ctx as never, {
    storeFor: () => store as never,
    agents: () => ({ get: () => agent }),
    log: () => undefined,
    logWarn: () => undefined,
    enabled: () => true,
  });

  await handlers.get('agent/turn-stopping')!({ agent, signal: new AbortController().signal });

  assert.notEqual(
    (live as Run).fixLoop?.state,
    'watching',
    '宿主在写回时凭空补出了一个 state=watching（没有任何「开始修复」）：监督状态的产生只能由 domain 的 startFixWatch 负责',
  );
});
