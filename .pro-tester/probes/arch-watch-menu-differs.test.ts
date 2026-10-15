/**
 * 同一次摘要、三块界面各说各话（修复停了但还有 2 条没结论时）。
 * 断言**正确行为**：跑失败 = 这条路径已经分叉（原文就是证据）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixWatchSummary } from '../../src/pro-tester/domain/fix-watch.js';
import { startFixWatch, stopFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { FixWatchMenu } from '../../src/pro-tester/panel/watch-menu.js';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';
import { segmentOf } from '../../src/pro-tester/panel/watch-segment.js';

function stoppedWithPending() {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  for (const [id, title] of [['f_a', '第一条问题'], ['f_b', '第二条问题']] as const) {
    run.findings.push({ id, title, kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  }
  run.fixLoop = stopFixWatch(startFixWatch({ at: 1 }), { reason: 'user-message', note: '用户在会话里发了消息' });
  return fixWatchSummary(run)!;
}

test('摘要说还剩 2 条：菜单那帧不许说"都已经有结论了"（三块界面的判据分叉了）', () => {
  const summary = stoppedWithPending();
  assert.equal(summary.state, 'stopped');
  assert.equal(summary.pending, 2, '真实摘要：还剩 2 条没结论');

  // 容器菜单的挂载首帧（与服务端渲染/首帧同一条路径）
  const menu = renderToStaticMarkup(createElement(FixWatchMenu, { call: async () => summary } as never));
  assert.doesNotMatch(menu, /都已经有结论了/, '摘要里 pending=2，菜单这一帧说"都已经有结论了"就是假话');
  assert.match(menu, /正在读/, '数据还没到就说"正在读"，不许先给一个结论');

  // 同一份摘要，另外两块界面：段的文案（用户最先看到的）
  const seg = segmentOf(summary, '')!;
  assert.equal(seg.label, '修复已停');
  assert.notEqual(seg.status, '', '停了但还剩 2 条时，段要说出为什么停');
});
