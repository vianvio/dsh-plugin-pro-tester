/**
 * 被拒的发现**不许悄悄消失**：几条被拒、为什么被拒，都要留在 run 里。
 *
 * 真发现：`absorb` 从前用一个静默 `catch` 把错误对象丢了，只写一句猜的文案——三条被拒看起来
 * 与"探针本来只报了三条"一模一样，而且原因写死成"缺标题或根因"，模型拿着这句去补也补不对
 * （`FindingRefused` 说的是缺哪一项，那才是要补的那一项）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { absorbChildResult } from '../src/pro-tester/dispatch/absorb.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';

const TASK = { id: 't_1', label: '架构探针', area: 'a', prompt: '', state: 'running' as const, provider: 'spawn', startedAt: 0, findingIds: [], evidenceIds: [], commandsRun: 0 };

test('三条被拒：条数、原始原因、报了几条，都在 run 里', () => {
  const run = createRun('被拒', { paths: [] });
  run.tasks.push({ ...TASK });
  absorbChildResult(run, { ...TASK }, {
    summary: 'A',
    commandsRun: [{ command: 'echo hi', output: 'hi' }],
    findings: [
      { title: '缺根因的这一条', kind: 'bug', severity: 'major', area: 'a', cause: '   ', evidenceIndex: 0 },
      { title: '', kind: 'bug', severity: 'major', area: 'a', cause: '缺标题', evidenceIndex: 0 },
      { title: '正常的这一条', kind: 'bug', severity: 'major', area: 'a', cause: 'a.ts:1 写反了', evidenceIndex: 0 },
    ],
  });
  assert.equal(run.findings.length, 1, '合规的那条照收');
  const notes = run.events.filter((event) => event.phase === 'note').map((event) => event.message);
  assert.ok(notes.some((line) => /2 条发现没能归档（一共报了 3 条）/.test(line)), `要有一句汇总（被拒不该悄悄消失）：${notes.join(' | ')}`);
  assert.ok(notes.some((line) => /发现必须有标题/.test(line)), '缺标题要说出"缺标题"');
  assert.ok(notes.some((line) => /必须写根因/.test(line)), '缺根因要说出"缺根因"——两种要补的东西不同');
  assert.equal(notes.some((line) => /缺标题或根因/.test(line)), false, '不许再用那句猜的文案');
});

test('一条都没被拒时不留噪音：正常回收的 run 里不该有"没能归档"', () => {
  const run = createRun('没被拒', { paths: [] });
  run.tasks.push({ ...TASK });
  absorbChildResult(run, { ...TASK }, {
    summary: 'A',
    commandsRun: [{ command: 'echo hi', output: 'hi' }],
    findings: [{ title: '一条正常发现', kind: 'bug', severity: 'minor', area: 'a', cause: 'a.ts:1 条件写反', evidenceIndex: 0 }],
  });
  assert.equal(run.findings.length, 1);
  assert.equal(run.events.some((event) => /没能归档/.test(event.message)), false);
});
