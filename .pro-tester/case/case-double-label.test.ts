import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixWatchSummary } from '../../src/pro-tester/domain/fix-watch.js';
import { startFixWatch, stopFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';

test('finished 态：芯片不该把「修复完成」显示两遍', () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: 'A', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.checklist = { results: { f_a: { status: 'fixed', at: 1 } } };
  // 生产里的那条路：宿主 decision=finish → stopFixWatch(loop, { reason: 'all-resolved' }, 'finished')
  run.fixLoop = stopFixWatch(startFixWatch({ at: 1 }), { reason: 'all-resolved', note: '每条都有归宿' }, 'finished');
  const summary = fixWatchSummary(run)!;
  const html = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => summary, initial: summary } as never));
  const text = html.replace(/<[^>]*>/g, '');
  console.log('CHIP_TEXT=', JSON.stringify(text));
  assert.equal((text.match(/修复完成/g) ?? []).length, 1, `「修复完成」出现 ${(text.match(/修复完成/g) ?? []).length} 次：${text}`);
});
