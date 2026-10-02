/**
 * persistence 层单测：记录纪律（拒收 / 去重 / 只升级不降级）、落盘与正常化、阶段推进。
 *
 * 这一层把 domain 的判据落到 run 上，所以测试看的是**run 的结果**：等级、证据条数、阶段。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { scratchPath } from './helpers/scratch.js';
import { FindingRefused, createRun, dismissChecks, markReported, pushEvent, recordCheckResult, recordEvidence, recordFinding, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';

test('没有标题或根因的发现会被拒（记录不是许愿池）', () => {
  const run = createRun('拒绝测试', { paths: [] });
  assert.throws(() => recordFinding(run, { title: '', kind: 'bug', severity: 'minor', area: 'a', cause: 'c', source: 'host' }), FindingRefused);
  assert.throws(() => recordFinding(run, { title: '有标题', kind: 'bug', severity: 'minor', area: 'a', cause: '  ', source: 'host' }), FindingRefused);
  assert.equal(run.findings.length, 0);
});

test('发现只有带上跑过的证据才算已验证；重复记录只升级不降级', () => {
  const run = createRun('证据测试', { paths: [] });
  const first = recordFinding(run, {
    title: '换个模型后上下文丢了',
    kind: 'bug',
    severity: 'major',
    area: 'handoff',
    where: 'handoff.ts:120',
    cause: '切换分支里没有读 marker',
    source: 'host',
  }).finding;
  assert.equal(first.evidenceLevel, 'static');

  // 同一个位置、同一个标题：合并成一条，并把等级抬上去。
  const again = recordFinding(run, {
    title: '换个模型后上下文丢了',
    kind: 'bug',
    severity: 'major',
    area: 'handoff',
    where: 'handoff.ts:120',
    cause: '切换分支里没有读 marker',
    source: 'host',
    repro: ['npm test -- handoff'],
    observed: 'expected 1 got 0',
    evidence: { command: 'node probe.mjs', output: 'transcriptLength=0', exitCode: 1 },
  });
  assert.equal(again.duplicate, true);
  assert.equal(run.findings.length, 1);
  assert.equal(again.finding.evidenceLevel, 'verified');
  assert.equal(run.evidence.length, 1);

  // 再来一条没有证据的重述：**不能**把它降回 static。
  recordFinding(run, { title: '换个模型后上下文丢了', kind: 'bug', severity: 'major', area: 'handoff', where: 'handoff.ts:120', cause: '同上', source: 'host' });
  assert.equal(run.findings[0]?.evidenceLevel, 'verified');
});

test('引用式证据（并行分派那条路）也算数：命令先归档、发现再指过去', () => {
  const run = createRun('引用证据', { paths: [] });
  const evidence = recordEvidence(run, { command: 'node probe.mjs', output: 'handoffAttached=false', source: 't_1' });
  const { finding } = recordFinding(run, {
    title: '首轮没带交接块',
    kind: 'bug',
    severity: 'major',
    area: 'handoff',
    cause: '判断写反',
    source: 't_1',
    evidenceIds: [evidence.id],
  });
  // 引用式证据同样算数：判据只看证据本身，不看它是新带的还是引用的。
  assert.equal(finding.evidenceLevel, 'verified');
  assert.deepEqual(finding.evidenceIds, [evidence.id]);
});

test('run 落盘后能读回来；坏文件不炸（面板打开时不该因为一个坏文件整页报错）', async () => {
  const path = scratchPath('roundtrip.json');
  const store = new RunStore(path);
  const run = createRun('落盘', { paths: ['src'] });
  pushEvent(run, 'scout', '开始');
  store.set(run);
  await store.persist();

  const reloaded = new RunStore(path);
  const loaded = await reloaded.load();
  assert.equal(loaded?.title, '落盘');
  assert.equal(loaded?.scope.paths[0], 'src');

  const corruptPath = scratchPath('corrupt.json');
  writeFileSync(corruptPath, '{ not json');
  assert.equal(await new RunStore(corruptPath).load(), null);
});

test('老 run 文件缺字段时被正常化：面板不会读到 undefined.findings', () => {
  const normalized = normalizeRun({ id: 'run_old', title: '老文件', scope: {}, phase: 'scout', createdAt: 0, updatedAt: 0 } as never);
  assert.deepEqual(normalized.scope.paths, []);
  assert.deepEqual(normalized.scope.targets, []);
  assert.deepEqual(normalized.findings, []);
  assert.deepEqual(normalized.evidence, []);
  assert.deepEqual(normalized.plan, { unit: [], e2e: [] });
  assert.deepEqual(normalized.tasks, []);
  assert.deepEqual(normalized.events, []);
});

test('待检查清单跟着 run 落盘：复核结果与移除都读得回来', async () => {
  const path = scratchPath('checklist.json');
  const store = new RunStore(path);
  const run = createRun('清单落盘', { paths: [] });
  const { finding } = recordFinding(run, { title: '一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host' });
  recordCheckResult(run, finding.id, { status: 'fixed', note: '复核过了' });
  dismissChecks(run, ['f_other']);
  store.set(run);
  await store.persist();

  const loaded = await new RunStore(path).load();
  assert.equal(loaded?.checklist?.results?.[finding.id]?.status, 'fixed');
  assert.equal(loaded?.checklist?.results?.[finding.id]?.note, '复核过了');
  assert.deepEqual(loaded?.checklist?.dismissed, ['f_other']);
  assert.equal(loaded?.findings.length, 1, '清单操作不影响发现本身');
});

test('阶段跟着事实走：scout → dispatch → verify → done', () => {
  const run = createRun('阶段', { paths: [] });
  assert.equal(run.phase, 'scout');

  // 宿主机自己记一条发现：至少已经不在侦察了。
  recordFinding(run, { title: 'x', kind: 'risk', severity: 'minor', area: 'a', cause: 'c', source: 'host' });
  assert.equal(run.phase, 'verify', '没有探针但有发现 → 验证阶段');

  // 派出探针：排队/在跑 → 分派阶段。
  const task = startTask(run, { label: 'A', area: 'a', prompt: 'p', provider: 'spawn' });
  assert.equal(run.phase, 'dispatch');

  // 回收：全部结束 → 验证阶段。
  settleTask(run, task, { state: 'ok' });
  assert.equal(run.phase, 'verify');

  // 出报告 → 完成。
  markReported(run);
  assert.equal(run.phase, 'done');
  assert.ok(run.reportAt);
});
