/** 缺口⑥：bd125188 的「没清空就一直推下一条」只在域层验过（手工把 nudges 置成 50）；宿主侧 :66 的
 * attempt 累加从没跑过第二轮——面板与状态栏的「拦 K / 已推 N 次」读的就是它。今天绿（补覆盖）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('连着两轮拦截：nudges 累加到 2，两次推的都是清单里还没归宿的那一条', async () => {
  const store = new RunStore(scratchPath(`p4-nudges-${Math.random().toString(36).slice(2)}.json`));
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  store.set(run);
  const steered: string[] = [];
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  installFixLoop({ on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never, {
    storeFor: () => store, agents: () => ({ get: () => ({ id: 's' }) }), log: () => undefined, logWarn: () => undefined, enabled: () => true,
  });
  const agent = { id: 's', steer: (m: { content: { text: string }[] }) => void steered.push(m.content[0]!.text) };
  await handlers.get('agent/turn-stopping')!({ agent, signal: new AbortController().signal });
  await handlers.get('agent/turn-stopping')!({ agent, signal: new AbortController().signal });
  assert.equal(steered.length, 2, '两轮都要拦（没有次数上限）');
  assert.equal(store.current()!.fixLoop?.nudges, 2, '显示计数要累加，不能被覆盖成 1');
  assert.match(steered[1]!, /第一条问题/, '第二轮推的仍是那一条还没归宿的（清单自己收敛）');
});
