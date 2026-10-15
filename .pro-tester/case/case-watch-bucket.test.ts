import assert from 'node:assert/strict';
import test from 'node:test';
import '../../test/helpers/scratch.js'; // 临时 home：这条用例绝不碰真实的 ~/.agent-mesh
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStores } from '../../src/pro-tester/persistence/stores.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { watchHandlers } from '../../src/pro-tester/panel-rpc/watch-handlers.js';

const SESSION = 'session-96545d29-5056-4f18-88e7-96113ea30e2e';

function runWithWatchingFix() {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: 'A', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 1 });
  return run;
}

test('状态栏那条路读的是哪个会话：客户端发的 body 没有 sessionId（lib/client.js:2397/2514/2582）', async () => {
  const stores = new RunStores();
  stores.for(SESSION).set(runWithWatchingFix()); // 这个会话正在修复
  const deps = { storeFor: (id?: string) => stores.for(id), log: () => {}, logWarn: () => {} } as never;

  const asClientSends = await watchHandlers['pro-tester/watch']!({} as never, deps); // ← 客户端真实发的
  const asTestSends = await watchHandlers['pro-tester/watch']!({ sessionId: SESSION } as never, deps); // ← fix-watch.test.ts:36 模型的那个
  console.log('AS_CLIENT_SENDS=', JSON.stringify(asClientSends), 'AS_TEST_SENDS=', JSON.stringify(asTestSends && { state: asTestSends.state, pending: asTestSends.pending }));
  assert.ok(asClientSends, '会话里正在修复时，状态栏必须读到「修复中」——读到 null 就等于这段进度永远不显示');
});
