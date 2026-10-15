/** 状态条（段 / 芯片 / 菜单）那条 `/watch` 调用必须落在**当前会话**那份 run 上。 */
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
  storeFor: (id?: string) => stores.for(id), subagents: undefined, resolveParent: () => fakeParent(),
  webRecipe: testWebRecipe, log: () => undefined, logWarn: () => undefined,
}) as never;

test('会话里在修：芯片那次不带 payload 的调用必须读得到（实际读到的是 __no-session__ 桶）', async () => {
  const stores = new RunStores({ noteMigration: false });
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 100 });
  stores.for('session-1').set(run);
  const chipCall = await watchHandlers['pro-tester/watch']!({} as never, deps(stores));
  assert.notEqual(chipCall, null, '会话里正在修：状态条必须读得到这份进度');
});

test('反方向：__no-session__ 桶里那份进度不该出现在每个会话的状态条上', async () => {
  const stores = new RunStores({ noteMigration: false });
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = startFixWatch({ at: 100 });
  stores.for(undefined).set(run);
  const chipCall = await watchHandlers['pro-tester/watch']!({} as never, deps(stores));
  assert.equal(chipCall, null, '别的会话的修复进度不该串到这条状态条上');
});
