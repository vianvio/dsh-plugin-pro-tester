/**
 * 用例的**纯规则**：什么算"一条能跑的用例"、跑到哪一步、面板与报告该数成什么。
 *
 * 与 `case-run.test.ts` 的分工：那边是真跑（真落盘、真 `node --test`、真归档证据）；这边不碰进程——
 * 规则被单测直接钉住，面板、报告、状态三处就不可能对"这条能不能跑、跑没跑过"各有各的说法。
 * 公用材料在 `helpers/case-fixture.ts`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { caseStats, isRunnable, normalizeCase } from '../src/pro-tester/domain/case.js';
import { recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { FAILING, makeRepo, storeWithCase } from './helpers/case-fixture.js';

test('用例的形状规则：半截 case 不算"有用例"（不然面板会画一个点了没反应的按钮）', () => {
  assert.equal(normalizeCase(undefined), undefined);
  assert.equal(normalizeCase({}), undefined, '空对象 = 没有用例');
  assert.equal(isRunnable(normalizeCase({ target: 'x.test.mjs' })), false, '只有落点、没有代码 → 跑不了（形状规整只丢空对象，跑不跑得动由 isRunnable 判）');
  assert.equal(normalizeCase({ code: '   ' }), undefined, '空代码 = 还只是描述');
  assert.equal(isRunnable({ code: 'test(1)' }), true);
  assert.equal(isRunnable({ code: '' }), false);
  assert.equal(isRunnable(undefined), false);
  // 没有 evidenceId 的"最近一次跑"是指不到证据的，丢掉。
  assert.deepEqual(normalizeCase({ code: 'test(1)', run: { at: 1, exitCode: 0, command: 'x' } }), { code: 'test(1)' });
  assert.deepEqual(normalizeCase({ code: 'test(1)', target: ' a.test.mjs ', command: ' node --test a.test.mjs ' }), { code: 'test(1)', target: 'a.test.mjs', command: 'node --test a.test.mjs' });
});

test('caseStats：只数真带代码的；跑过的分"抓住现象 / 通过"两种（面板与报告的数从这里来）', () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: FAILING }, repo);
  const run = store.current()!;
  recordFinding(run, { title: '没有用例的怀疑', kind: 'risk', severity: 'minor', area: 'x', cause: '读代码', source: 'host' });
  let stats = caseStats(run.findings);
  assert.deepEqual([stats.total, stats.runnable, stats.missing, stats.ran, stats.caught, stats.passing], [2, 1, 1, 0, 0, 0]);

  run.findings[0]!.case!.run = { at: Date.now(), exitCode: 1, evidenceId: 'ev_1', command: 'node --test x' };
  stats = caseStats(run.findings);
  assert.deepEqual([stats.ran, stats.caught, stats.passing], [1, 1, 0], '失败 = 现象被抓住');
  run.findings[0]!.case!.run = { at: Date.now(), exitCode: 0, evidenceId: 'ev_2', command: 'node --test x' };
  assert.deepEqual([caseStats(run.findings).caught, caseStats(run.findings).passing], [0, 1], '通过 = 这条路径当前没问题');
});

test('重述一条已有发现：用例补上了就用它，**已经跑出来的结论不能被抹掉**', () => {
  const repo = makeRepo();
  const store = storeWithCase(undefined, repo);
  const run = store.current()!;
  const id = run.findings[0]!.id;
  const base = { title: '切换后没有附交接块', kind: 'bug' as const, severity: 'major' as const, area: 'handoff', where: 'handoff.ts:120', cause: 'c', source: 'host' };

  // 第一次重述：补上用例。
  recordFinding(run, { ...base, case: { code: FAILING } });
  assert.equal(run.findings.length, 1, '同一处同名发现不重复记');
  assert.equal(run.findings[0]!.id, id);
  assert.equal(isRunnable(run.findings[0]!.case), true, '补上的用例要收下');
  // 跑过一次之后，模型再说一遍同一句话（没带用例）——跑动结论必须还在。
  run.findings[0]!.case!.run = { at: 1, exitCode: 1, evidenceId: 'ev_1', command: 'node --test x' };
  recordFinding(run, base);
  assert.deepEqual(run.findings[0]!.case?.run, { at: 1, exitCode: 1, evidenceId: 'ev_1', command: 'node --test x' });
  assert.equal(run.findings[0]!.case?.code, FAILING, '已有的用例代码也不能被半截对象覆盖');
});

test('重述一条发现只补落点/命令：**空 code 不许擦掉已经记下的用例代码**', () => {
  // 真发现 f_02a33892：模型第二次提同一条发现时常常只补 `target`（`{ code: '', target: 'x.test.ts' }`），
  // 而 `{ ...existing, ...incoming }` 会把 `code` 覆盖成空串——面板与报告从此显示「无用例」，
  // 代码其实早就写好并跑过了。合并判据只有一份：`domain/case.ts` 的 `mergeCase`。
  const repo = makeRepo();
  const store = storeWithCase({ code: FAILING }, repo);
  const run = store.current()!;
  const base = { title: '切换后没有附交接块', kind: 'bug' as const, severity: 'major' as const, area: 'handoff', where: 'handoff.ts:120', cause: 'c', source: 'host' };

  recordFinding(run, { ...base, case: { code: '', target: 'test/handoff.test.ts' } });
  assert.equal(isRunnable(run.findings[0]!.case), true, '重述之后代码要在（空 code 不能覆盖）');
  assert.equal(run.findings[0]!.case?.code, FAILING);
  assert.equal(run.findings[0]!.case?.target, 'test/handoff.test.ts', '重述补上的落点也要收下');

  // 反向也成立：重述带了新代码、但磁盘上已有跑动结论 → 结论与代码成对保留（证据对得上那段代码）。
  run.findings[0]!.case!.run = { at: 1, exitCode: 1, evidenceId: 'ev_1', command: 'node --test x' };
  recordFinding(run, { ...base, case: { code: "test('另一段', () => {});", target: 'other.test.mjs' } });
  assert.equal(run.findings[0]!.case?.code, FAILING, '已经跑出结论的用例不许被换掉（那条结论是这段代码跑出来的）');
  assert.equal(run.findings[0]!.case?.run?.evidenceId, 'ev_1');
});
