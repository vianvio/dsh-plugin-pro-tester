/**
 * 同一份"修复完成"摘要，芯片那行只该出现一次「修复完成」。
 *
 * 真链路上跑：domain 的 finish 判决 → 摘要 → 芯片 SSR。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { onTurnStopping, startFixWatch, stopFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { fixWatchSummary } from '../../src/pro-tester/domain/fix-watch.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';

test('修复完成时，状态栏那行只出现一次「修复完成」', () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1', where: 'src/a.ts:10' } as never);
  run.fixLoop = startFixWatch({ at: 100 });
  run.checklist = { results: { f_a: { status: 'fixed', at: 200 } } };

  const decision = onTurnStopping(run, { aborted: false, at: 200 });
  assert.equal(decision.kind, 'finish');
  run.fixLoop = stopFixWatch(run.fixLoop, { reason: decision.reason, note: decision.note }, 'finished');

  const summary = fixWatchSummary(run)!;
  assert.equal(summary.state, 'finished');
  const text = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => summary, initial: summary } as never)).replace(/<[^>]*>/g, '');
  assert.equal(text.match(/修复完成/g)?.length, 1, `这行里「修复完成」出现了 ${text.match(/修复完成/g)?.length} 次：${text}`);
});
