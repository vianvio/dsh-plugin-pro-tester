// bd125188 删掉两个闸门后只剩「没清空就一直推」：推了 50 次，诊断日志里应当有 50 行可筛的痕迹。
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('每推一条都要留一行带现场（sessionId / 第几次 / 还剩几条）的诊断日志', async () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  const store = new RunStore(scratchPath(`probe6-nudge-${Math.random().toString(36).slice(2)}.json`));
  store.set(run);

  const lines: { message: string; data?: Record<string, unknown> }[] = [];
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;
  const steered: string[] = [];
  const agent = { id: 's-1', steer: (message: { content: { text: string }[] }) => void steered.push(message.content[0]!.text) };
  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => agent }),
    log: (message, data) => void lines.push({ message, data }),
    logWarn: (message, data) => void lines.push({ message, data }),
    enabled: () => true,
  });

  const handler = handlers.get('agent/turn-stopping')!;
  for (let index = 0; index < 50; index += 1) await handler({ agent, signal: new AbortController().signal });

  assert.equal(store.current()!.fixLoop?.nudges, 50, '50 次都真的推出去了');
  assert.equal(store.current()!.fixLoop?.state, 'watching', '没有次数上限：推 50 次仍在盯');
  assert.equal(steered.length, 50, '50 条催办真的投进了会话');
  const traceable = lines.filter((line) => typeof line.data?.attempt === 'number' && typeof line.data?.pending === 'number');
  assert.equal(traceable.length, 50, `每次推都要留一行能筛的痕迹（带 attempt 与 pending），实际 ${traceable.length} 行；日志总数 ${lines.length} 行`);
});
