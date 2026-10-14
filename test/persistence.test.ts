/**
 * persistence 层单测：记录纪律（拒收 / 去重 / 只升级不降级）、证据上限、待检查清单、阶段推进。
 *
 * 这一层把 domain 的判据落到 run 上，所以测试看的是**run 的结果**：等级、证据条数、阶段。
 * 落盘/读盘/并发写这些 Store 行为在 `test/run-store.test.ts`（记录纪律与 Store 行为是两件事，分开才好读）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { scratchPath } from './helpers/scratch.js';
import { FindingRefused, createRun, dismissChecks, markReported, pushEvent, recordCheckResult, recordEvidence, recordFinding, settleOrphans, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';
import { MAX_EVIDENCE } from '../src/pro-tester/domain/types.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';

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

test('用例跟着发现落盘、读得回来：判词不丢，老数据（没有 outcome）按 exitCode 补推', async () => {
  // 真发现 f_3abf30bc：改坏 normalize 与 recordFinding 的用例合并，264 条测试仍全绿——用例与它
  // 的跑动结论在"落盘/重读"这一处没有任何覆盖。这一条跑真 store：写盘 → 新 store 读回 → 比对。
  const path = scratchPath('case-roundtrip.json');
  const store = new RunStore(path);
  const run = createRun('用例落盘', { paths: [] });
  const { finding } = recordFinding(run, {
    title: '加法坏了',
    kind: 'bug',
    severity: 'major',
    area: 'math',
    cause: 'math.ts:1 写错',
    source: 'host',
    case: { code: "test('加法', () => {});", target: 'test/math.test.ts', command: 'node --test test/math.test.ts', run: { at: 1, exitCode: 1, evidenceId: 'ev_1', command: 'node --test test/math.test.ts', outcome: 'caught' } },
  });
  store.set(run);
  await store.persist();

  const loaded = await new RunStore(path).load();
  const saved = loaded?.findings.find((item) => item.id === finding.id);
  assert.equal(saved?.case?.code, "test('加法', () => {});", '用例代码要读得回来');
  assert.equal(saved?.case?.target, 'test/math.test.ts');
  assert.equal(saved?.case?.run?.outcome, 'caught', '判词落盘、读回都在');
  assert.equal(saved?.case?.run?.evidenceId, 'ev_1', '跑动结论要指得到证据');

  // 老数据：那时还没有 `outcome` 这个字段，读的时候按同一份判据补推（超时/没跑起来也算得出来）。
  const legacy = normalizeRun({ ...structuredClone(run), findings: [{ ...finding, case: { code: 'test(1)', run: { at: 1, exitCode: 124, evidenceId: 'ev_2', command: 'node --test x' } } }] } as never);
  assert.equal(legacy?.findings[0]?.case?.run?.outcome, undefined, '读盘不替老数据编一个新字段');
  const { caseOutcomeOf } = await import('../src/pro-tester/domain/case.js');
  assert.equal(caseOutcomeOf(legacy?.findings[0]?.case?.run), 'timeout', '按 exitCode 补推：124 是超时，不是"抓住现象"');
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

test('宿主重启：上一进程留下的"在跑/排队"被如实标成失败，不留在那永远显示"跑着"', () => {
  const run = createRun('重启前', { paths: [] });
  const running = startTask(run, { label: '架构', area: 'a', prompt: 'p', provider: 'spawn' });
  running.state = 'running';
  const queued = startTask(run, { label: '重复代码', area: 'b', prompt: 'p', provider: 'spawn' });
  const done = startTask(run, { label: '早就跑完了', area: 'c', prompt: 'p', provider: 'spawn' });
  settleTask(run, done, { state: 'ok' });

  assert.equal(settleOrphans(run), 2, '只动 running/queued');
  assert.equal(running.state, 'failed');
  assert.equal(queued.state, 'failed');
  assert.match(running.error ?? '', /宿主重启/);
  assert.ok(running.endedAt, '结束时间要落上：面板靠它算耗时');
  assert.equal(done.state, 'ok', '已经结束的任务一个字都不动');
  assert.equal(run.phase, 'verify', '没有在跑的探针了 → 阶段不能再停在"并行分派"');

  // 已经都结束了：再清一次是空的（幂等）。
  assert.equal(settleOrphans(run), 0);
});
test('证据超过上限：丢最老的，并把悬空引用一起清掉（等级由证据推，证据没了就得降级）', () => {
  const run = createRun('上限', { paths: [] });
  const { finding: old } = recordFinding(run, {
    title: '靠老证据站住的一条',
    kind: 'bug',
    severity: 'major',
    area: 'a',
    cause: 'c',
    source: 'host',
    evidence: { command: 'echo old', output: 'old' },
  });
  assert.equal(old.evidenceLevel, 'verified');

  // 再灌满：把上面那条推过上限。
  for (let i = 0; i < MAX_EVIDENCE + 5; i += 1) recordEvidence(run, { command: `echo ${i}`, output: 'x', source: 'host' });

  assert.equal(run.evidence.length, MAX_EVIDENCE, '证据留在上限内');
  assert.equal(old.evidenceIds.length, 0, '被驱逐的证据不能还挂在发现上（悬空引用）');
  assert.equal(old.evidenceLevel, 'static', '唯一的证据没了 → 如实降回"仅静态"，报告里不再算"可复现"');
  assert.ok(run.events.some((event) => /证据超过上限/.test(event.message) && /降回/.test(event.message)), '降级要留一条事件：不能悄悄发生');
  // 报告分区跟着变：它现在属于"未验证的怀疑"，而不是"可复现的问题"。
  const report = renderReport(run);
  assert.doesNotMatch(report.slice(report.indexOf('## 一、可复现的问题'), report.indexOf('## 二、未验证的怀疑')), /靠老证据站住的一条/);
});

test('证据驱逐不刷屏：真正的派发/回收事件留在缓冲里，驱逐通知被合并（真发现 f_bcd64538）', () => {
  const run = createRun('事件洪水', { paths: [], mode: 'describe', targets: [], repo: '/tmp/x' });
  pushEvent(run, 'dispatch', '关键过程：派了 8 个探针');
  pushEvent(run, 'verify', '关键过程：回收完成');
  // 超过上限 320 条：从前每一条都推一条"证据超过上限"，事件环形缓冲被通知占满。
  for (let i = 0; i < MAX_EVIDENCE + 320; i += 1) recordEvidence(run, { command: `cmd ${i}`, output: `out ${i}`, source: 'host' });

  const evictions = run.events.filter((event) => /证据超过上限/.test(event.message));
  assert.ok(evictions.length <= 3, `驱逐通知要被合并成每次一批一条（实际 ${evictions.length} 条）`);
  assert.ok(evictions.some((event) => Number(event.data?.dropped) >= 100), '合并后的通知要带上累计丢弃条数');
  assert.ok(run.events.some((event) => event.message === '关键过程：派了 8 个探针'), '真正的派发过程不能被挤出环形缓冲');
  assert.ok(run.events.some((event) => event.message === '关键过程：回收完成'));
  const last40 = run.events.slice(-40);
  assert.ok(last40.some((event) => event.phase === 'dispatch'), '报告最后 40 条里要有真实过程事件');
  assert.ok(last40.filter((event) => /证据超过上限/.test(event.message)).length <= 3);
});

test('证据被驱逐时，复核结论的证据引用一起清掉：不许留下悬空 id（真发现 f_7f14e88f）', () => {
  const run = createRun('复核死链', { paths: [] });
  const { finding } = recordFinding(run, { title: '一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host' });
  const evidence = recordEvidence(run, { command: 'node probe.mjs', output: 'still broken', source: 't_check' });
  const task = startTask(run, { label: '复核它', area: 'a', prompt: 'p', provider: 'spawn', checkOf: finding.id });
  task.evidenceIds.push(evidence.id);
  recordCheckResult(run, finding.id, { status: 'unfixed', note: '还在', evidenceIds: [evidence.id], taskId: task.id });
  assert.deepEqual(run.checklist!.results![finding.id]!.evidenceIds, [evidence.id]);

  // 灌满：把那条复核证据推过上限。
  for (let i = 0; i < MAX_EVIDENCE; i += 1) recordEvidence(run, { command: `echo ${i}`, output: 'x', source: 'host' });

  assert.equal(run.evidence.some((item) => item.id === evidence.id), false, '那条复核证据确实被驱逐了');
  assert.deepEqual(run.checklist!.results![finding.id]!.evidenceIds, [], '复核结论里不能留下已驱逐的 id');
  const alive = new Set(run.evidence.map((item) => item.id));
  assert.ok(run.findings.every((item) => item.evidenceIds.every((id) => alive.has(id))), '发现的引用不许悬空');
  assert.ok(run.tasks.every((item) => item.evidenceIds.every((id) => alive.has(id))), '任务的引用不许悬空');
  assert.ok(Object.values(run.checklist!.results ?? {}).every((result) => (result.evidenceIds ?? []).every((id) => alive.has(id))));
  assert.ok(run.events.some((event) => /复核结论里被驱逐的证据引用/.test(event.message)), '清掉复核引用这件事要说出来');
});

