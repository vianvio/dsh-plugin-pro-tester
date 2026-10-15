import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixWatchSummary } from '../src/pro-tester/domain/fix-watch.js';
import { startFixWatch, stopFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { FixWatchItem } from '../src/pro-tester/panel/watch-item.js';
import { segmentOf } from '../src/pro-tester/panel/watch-segment.js';

/** 生产里真实出现的那条路：宿主 decision=finish → stopFixWatch(loop, {reason:'all-resolved'}, 'finished')（host/fix-loop.ts:58）。 */
function finishedRun() {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: 'A', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.checklist = { results: { f_a: { status: 'fixed', at: 1 } } };
  run.fixLoop = stopFixWatch(startFixWatch({ at: 1 }), { reason: 'all-resolved', note: '清单里每条都有归宿' }, 'finished');
  return run;
}

test('段：状态条上「修复完成」不该作为 label 与 status 各写一遍', () => {
  const summary = fixWatchSummary(finishedRun())!;
  const segment = segmentOf(summary)!;
  console.log('SEGMENT=', JSON.stringify(segment));
  assert.notEqual(segment.status, segment.label, 'label 与 status 是两段文本：重复写同一句话等于同一张表被两个所有者各拼了一遍');
});

test('芯片：finished 态不该把「修复完成」显示两遍', () => {
  const summary = fixWatchSummary(finishedRun())!;
  const html = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => summary, initial: summary } as never));
  const text = html.replace(/<[^>]*>/g, '');
  console.log('CHIP_TEXT=', JSON.stringify(text));
  assert.equal((text.match(/修复完成/g) ?? []).length, 1, `「修复完成」出现了 ${(text.match(/修复完成/g) ?? []).length} 次`);
});
