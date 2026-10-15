/**
 * 同一份摘要、同一个读失败：芯片与容器段必须给出同一句话。
 *
 * 两份实现：`panel/watch-item.tsx`（兜底芯片）与 `panel/watch-segment.ts` 的 `segmentOf`（容器段）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { segmentOf } from '../../src/pro-tester/panel/watch-segment.js';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';

const chipText = (summary: unknown, broken: string, seenFix: boolean): string =>
  renderToStaticMarkup(
    createElement(FixWatchItem, { call: async () => summary, initial: summary, initialBroken: broken, initialSeenFix: seenFix } as never),
  )
    .replace(/<[^>]*>/g, '')
    .replace(/&#x27;/g, "'")
    .trim();

test('读失败：两边说同一句话（都带原因）', () => {
  const summary = null;
  const broken = '宿主半没有上线（Unknown endpoint）';
  const segment = segmentOf(summary, broken, true);
  assert.ok(segment, '见过修复之后读失败：段要注册');
  assert.ok(chipText(summary, broken, true).includes(broken), `芯片那行要带上真原因，实际是「${chipText(summary, broken, true)}」`);
  assert.ok(String(segment.status).includes(broken), `段要带上真原因，实际是「${segment.status}」`);
});

test('「已停」+ 认不出的原因：两边的 status 都是字符串，且都别丢掉 note', () => {
  const summary = { state: 'stopped', since: 1, nudges: 0, pending: 1, total: 3, items: [], stopReason: 'disabled', note: '这次不该动手' };
  const segment = segmentOf(summary as never)!;
  assert.equal(typeof segment.status, 'string', `段契约说 status 是 string，实际是 ${typeof segment.status}`);
  assert.ok(segment.status.length > 0, '停下来的原因不该在段上消失');
  assert.ok(chipText(summary, '', true).includes('这次不该动手'), '芯片要显示 note');
});
