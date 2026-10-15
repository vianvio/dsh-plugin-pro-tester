/**
 * 探针 5：状态条那条读路径**到底读的是哪一份 run**。
 *
 * 芯片/段/菜单三处都是 `call('pro-tester/watch')`——**不带 payload**；宿主那侧
 * `watchHandlers` 用 `deps.storeFor(textOf(body,'sessionId'))` 取 store，而 `sessionKey(undefined)`
 * 落到 `__no-session__`（`persistence/home.ts:25`）。这里用真 `RunStores` 把两边各问一遍。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { RunStores } from '../../src/pro-tester/persistence/stores.js';
import { watchHandlers } from '../../src/pro-tester/panel-rpc/watch-handlers.js';
import { startFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { fakeParent } from '../../test/helpers/subagents.js';
import { testWebRecipe } from '../../test/helpers/web-recipe.js';
import '../../test/helpers/scratch.js';

const deps = (stores: RunStores) => ({
  storeFor: (sessionId?: string) => stores.for(sessionId),
  subagents: undefined, resolveParent: () => fakeParent(), webRecipe: testWebRecipe,
  log: () => undefined, logWarn: () => undefined,
}) as never;

function watchingRun() {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 100 });
  return run;
}

test('会话里在修：不带 sessionId 的那次调用（芯片/段的真实调用）读得到吗', async () => {
  const stores = new RunStores({ noteMigration: false });
  stores.for('session-1').set(watchingRun());
  const withSession = await watchHandlers['pro-tester/watch']!({ sessionId: 'session-1' } as never, deps(stores));
  const chipCall = await watchHandlers['pro-tester/watch']!({} as never, deps(stores));
  console.log('[探针5] {sessionId:session-1} →', JSON.stringify(withSession));
  console.log('[探针5] {}（芯片真实调用）→', JSON.stringify(chipCall));
  assert.notEqual(chipCall, null, '会话里正在修：状态条那次调用必须读得到这份修复进度');
  assert.deepEqual(chipCall, withSession, '状态条读到的必须与面板同一份（同一个会话）');
});

test('反方向：__no-session__ 桶里那份修复进度会出现在**每个**会话的状态条上（跨会话串味）', async () => {
  const stores = new RunStores({ noteMigration: false });
  stores.for(undefined).set(watchingRun());          // 从设置页（没有会话）开的那次测试
  const inSession = await watchHandlers['pro-tester/watch']!({} as never, deps(stores));
  console.log('[探针5] __no-session__ 有修复时，芯片那次调用读到：', JSON.stringify(inSession));
  assert.equal(inSession, null, '别的会话（以及任何会话）的状态条不该显示 __no-session__ 桶里的修复');
});
