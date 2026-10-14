// 未提交改动给 pre-step 的 catch 补了 logWarn（方向对），但那行不带会话 id / 消息 id，现场钉不住。
// （这条路径正是 2026-10-14 那次"DSH 发不出消息"的现场。）
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('pre-step 出错时的留痕要带上是哪个会话、哪条消息', async () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  const store = new RunStore(scratchPath(`probe6-prestep-${Math.random().toString(36).slice(2)}.json`));
  store.set(run);

  const warns: { message: string; data?: Record<string, unknown> }[] = [];
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's-42' }) }),
    log: () => undefined,
    logWarn: (message, data) => void warns.push({ message, data }),
    enabled: () => { throw new Error('开关读爆了'); }, // 监督自己出错 → 走那个兜底 catch
  });

  const passed = await handlers.get('agent/pre-step')!(
    { agent: { id: 's-42' }, messages: [{ id: 'm-77', role: 'user', source: { kind: 'user' } }] },
    () => ({ kind: 'enter', messages: [] }),
  );
  assert.deepEqual(passed, { kind: 'enter', messages: [] }, '出错也不许弄坏投递链（未提交改动修的就是这个）');
  assert.equal(warns.length, 1, '出错要留一行');
  assert.equal(warns[0]!.data?.sessionId, 's-42', `留痕必须带会话 id，实际 data = ${JSON.stringify(warns[0]!.data)}`);
  assert.equal(warns[0]!.data?.messageId, 'm-77', '留痕还要带这条消息的 id，才能回放是哪一步');
});
