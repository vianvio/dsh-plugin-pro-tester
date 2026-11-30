// @purpose tester_resolve 工具单测：覆盖空数组、未知 id、非法归宿、wontfix/manual 缺 note 拒收，以及正常写回 checklist.results 与状态汇总
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/tools-resolve.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import '../../../test/helpers/scratch.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { createRun, recordFinding } from '../../../src/pro-tester/persistence/mutations.js';
import { resolveTool } from '../../../src/pro-tester/tools/resolve.js';
import { checklistStats } from '../../../src/pro-tester/domain/checklist.js';
import { scratchPath } from '../../../test/helpers/scratch.js';
import { execCtx } from '../../../test/helpers/exec-ctx.js';

function makeHarness() {
  const store = new RunStore(scratchPath(`unit-resolve-${Date.now()}-${Math.random().toString(36).slice(2)}.json`));
  const logs: string[] = [];
  const tool = resolveTool({ storeFor: () => store, log: (m) => logs.push(m) } as never);
  return { store, tool, logs };
}

test('tester_resolve：写回 fixed / wontfix / manual 并同步更新 checklistStats', async () => {
  const { store, tool, logs } = makeHarness();
  const run = createRun('归宿写回测试', { paths: ['src'] });
  const a = recordFinding(run, { title: 'A', kind: 'bug', severity: 'blocker', area: 'a', cause: 'a.ts:1', source: 't1', evidence: { command: 'pwd', output: '/tmp' } }).finding;
  const b = recordFinding(run, { title: 'B', kind: 'risk', severity: 'minor', area: 'b', cause: 'b.ts:2', source: 't1', evidence: { command: 'pwd', output: '/tmp' } }).finding;
  const c = recordFinding(run, { title: 'C', kind: 'architecture', severity: 'major', area: 'c', cause: 'c.ts:3', source: 't1', evidence: { command: 'pwd', output: '/tmp' } }).finding;
  store.set(run);

  const raw = String(await tool.execute({
    outcomes: [
      { id: a.id, status: 'fixed' },
      { id: b.id, status: 'wontfix', note: '按既有协议保持兼容' },
      { id: c.id, status: 'manual', note: '需人工确认 c.ts:3 拆分边界' },
    ],
  }, execCtx()));
  const parsed = JSON.parse(raw) as { written: { id: string; status: string }[] };
  assert.equal(parsed.written.length, 3);
  const stats = checklistStats(store.current()!);
  assert.equal(stats.fixed, 1);
  assert.equal(stats.wontfix, 1);
  assert.equal(stats.manual, 1);
  assert.equal(stats.open, 0);
  assert.ok(logs.some((m) => m.includes('写回归宿')));
});

test('tester_resolve：缺少 run、空列表或未知 findingId 一律拒绝', async () => {
  const { store, tool } = makeHarness();
  await assert.rejects(() => tool.execute({ outcomes: [{ id: 'f_1', status: 'fixed' }] }, execCtx()), /还没有 run|先开一次测试/);

  const run = createRun('拒收测试', { paths: ['src'] });
  recordFinding(run, { title: 'A', kind: 'bug', severity: 'major', area: 'a', cause: 'a.ts:1', source: 't1' });
  store.set(run);
  await assert.rejects(() => tool.execute({ outcomes: [] }, execCtx()), /没有给 outcomes/);
  await assert.rejects(() => tool.execute({ outcomes: [{ id: '', status: 'fixed' }] }, execCtx()), /没给 id/);
  await assert.rejects(() => tool.execute({ outcomes: [{ id: 'f_nope', status: 'fixed' }] }, execCtx()), /清单里没有这条发现/);
});

test('tester_resolve：wontfix / manual 缺理由（空或纯空白）以及非法状态必须被拒', async () => {
  const { store, tool } = makeHarness();
  const run = createRun('理由校验', { paths: ['src'] });
  const f = recordFinding(run, { title: 'A', kind: 'bug', severity: 'major', area: 'a', cause: 'a.ts:1', source: 't1' }).finding;
  store.set(run);
  await assert.rejects(() => tool.execute({ outcomes: [{ id: f.id, status: 'wontfix' }] }, execCtx()), /必须写理由/);
  await assert.rejects(() => tool.execute({ outcomes: [{ id: f.id, status: 'manual', note: '   ' }] }, execCtx()), /必须写理由/);
  await assert.rejects(() => tool.execute({ outcomes: [{ id: f.id, status: 'unknown' as never }] }, execCtx()), /fixed|wontfix|manual|must be one of/);
});
