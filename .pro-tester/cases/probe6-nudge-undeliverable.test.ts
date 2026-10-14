// 催办投不出去时，唯一能说明"监督在空转"的线索是 steerAgent 那行 warn —— 它不带会话 id。
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('催办投递失败那行 warn 要带上会话 id（否则查不出"哪个会话在空转"）', async () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  const store = new RunStore(scratchPath(`probe6-undeliverable-${Math.random().toString(36).slice(2)}.json`));
  store.set(run);

  const warns: { message: string; data?: Record<string, unknown> }[] = [];
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;
  // 投递口在但会抛（宿主换了形状 / inbox 已关）：真实存在的一类失败。
  const agent = { id: 's-9', steer: () => { throw new Error('inbox 已经关了'); } };
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => agent }),
    log: () => undefined,
    logWarn: (message, data) => void warns.push({ message, data }),
    enabled: () => true,
  });

  await handlers.get('agent/turn-stopping')!({ agent, signal: new AbortController().signal });
  assert.equal(store.current()!.fixLoop?.state, 'watching', '推不出去也照样停在 watching（没有上限会兜住）');
  assert.equal(store.current()!.fixLoop?.nudges, 1, '次数照样 +1，看不出"这条根本没送到"');
  assert.equal(warns.length, 1, '投递失败要留一行');
  assert.equal(warns[0]!.data?.sessionId, 's-9', `投递失败那行必须带会话 id，实际 data = ${JSON.stringify(warns[0]!.data)}`);
});
