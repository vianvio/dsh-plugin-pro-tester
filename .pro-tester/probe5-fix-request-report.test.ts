import assert from 'node:assert/strict';
import test from 'node:test';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { fixRequestText } from '../src/pro-tester/domain/fix-request.ts';
import type { Finding } from '../src/pro-tester/domain/types.js';
const finding = (id: string, title: string): Finding =>
  ({ id, title, kind: 'bug', severity: 'nit', area: 'a', cause: 'cause', repro: [], evidenceIds: [], createdAt: 0 }) as never;
test('没有报告文件时，工单不许说「全部条目在报告里」（同一段正文里两句话互相打架）', () => {
  const run = EMPTY_RUN('r_fix', '工单', { paths: [] });
  for (let i = 0; i < 43; i += 1) run.findings.push(finding(`f_${i}`, `第 ${i} 条`));
  const text = fixRequestText(run);
  assert.match(text, /还没出过报告/, '前置条件：这份 run 没有报告');
  assert.doesNotMatch(text, /全部条目在报告里/, `没有报告却让修的人去报告里找剩下的条目：${text.split('\n')[0]}`);
});
test('有报告时：被裁掉的条目要指向那个文件（路径逐字给出来）', () => {
  const run = EMPTY_RUN('r_fix', '工单', { paths: [] });
  for (let i = 0; i < 43; i += 1) run.findings.push(finding(`f_${i}`, `第 ${i} 条`));
  run.reportPath = '/repo/.pro-tester/reports/r_fix.md';
  const text = fixRequestText(run);
  assert.match(text, /全部条目在报告里/);
  assert.match(text, /`\/repo\/\.pro-tester\/reports\/r_fix\.md`/);
});
