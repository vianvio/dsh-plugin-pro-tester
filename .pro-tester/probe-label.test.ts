import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixWatchSummary } from '../src/pro-tester/domain/fix-watch.js';
import { startFixWatch, stopFixWatch } from '../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { FixWatchItem } from '../src/pro-tester/panel/watch-item.js';
import { segmentOf } from '../src/pro-tester/panel/watch-segment.js';

test('finished 态的文案：芯片与段各自算一遍 → 拼出重复的「修复完成 修复完成」', () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: 'A', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.checklist = { results: { f_a: { status: 'fixed', at: 1 } } };
  run.fixLoop = stopFixWatch(startFixWatch({ at: 1 }), { reason: 'all-resolved' });
  const summary = fixWatchSummary(run)!;
  const html = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => summary, initial: summary } as never));
  const text = html.replace(/<[^>]*>/g, '');
  console.log('CHIP_TEXT=', JSON.stringify(text.slice(0, 80)));
  console.log('SEGMENT=', JSON.stringify(segmentOf(summary)));
  assert.equal((text.match(/修复完成/g) ?? []).length, 1, '「修复完成」只该出现一次（现在标签表有三个所有者）');
});
