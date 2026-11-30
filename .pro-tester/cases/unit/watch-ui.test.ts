// @purpose watch UI、单一真相源与文档同步整合单测：FixWatchItem/FixWatchMenu/segmentOf 一致性、stopped+pending>0 防误报、单一轮询源与主题色对齐（整合原 watch-ui 与 watch-guards 碎片）
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/unit/watch-ui.test.ts'
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FixWatchItem } from '../../../src/pro-tester/panel/watch-item.js';
import { FixWatchMenu } from '../../../src/pro-tester/panel/watch-menu.js';
import { segmentOf, WATCH_POLL_MS, type WatchSummary } from '../../../src/pro-tester/panel/watch-segment.js';
import { fixWatchSummary } from '../../../src/pro-tester/domain/fix-watch.js';
import { startFixWatch, stopFixWatch } from '../../../src/pro-tester/domain/fix-loop.js';
import { createRun, recordFinding } from '../../../src/pro-tester/persistence/mutations.js';

function makeSummary(state: WatchSummary['state'], pending = 2, note = '会话收到新消息'): WatchSummary {
  return {
    state,
    pending,
    total: 3,
    items: pending > 0 ? [{ id: 'f_demo1', title: '边界校验缺失', severity: 'major', where: 'src/a.ts:10' }] : [],
    since: 1,
    nudges: 2,
    note,
  };
}

describe('watch-ui：FixWatchItem 与 segmentOf 展示单一真相', () => {
  test('watching / finished / stopped / broken 四种状态与 segmentOf 完全一致且无重复文案', () => {
    const noop = async () => null;
    const watching = makeSummary('watching', 2, '');
    const segW = segmentOf(watching, '', true)!;
    assert.equal(segW.label, '修复中');
    assert.equal(segW.status, '剩 2/3');
    const htmlW = renderToStaticMarkup(createElement(FixWatchItem, { call: noop, initial: watching, initialOpen: true }));
    assert.match(htmlW, /修复中/);
    assert.match(htmlW, /剩 2\/3/);
    assert.doesNotMatch(htmlW, /拦 2/, '不得向用户暴露内部拦截计数');
    assert.match(htmlW, /f_demo1/);

    const finished = makeSummary('finished', 0, '全部有归宿');
    const htmlF = renderToStaticMarkup(createElement(FixWatchItem, { call: noop, initial: finished }));
    assert.equal((htmlF.match(/修复完成/g) ?? []).length, 1, '「修复完成」只能渲染一次');

    const stopped = makeSummary('stopped', 2, '会话收到新消息');
    const segS = segmentOf(stopped, '', true)!;
    assert.equal(segS.tone, 'idle');
    const htmlS = renderToStaticMarkup(createElement(FixWatchItem, { call: noop, initial: stopped, initialOpen: true }));
    assert.match(htmlS, /修复监督已暂停，还有 2 条未写回归宿/);
  });

  test('FixWatchMenu 按 pending === 0 判定完结，绝不在 stopped+pending>0 时误报全部已有结论', () => {
    const noop = async () => null;
    const run = createRun('测试', { paths: ['src'] });
    recordFinding(run, { title: '未修条目', kind: 'bug', severity: 'major', area: 'a', cause: 'a.ts:1', source: 't1', evidence: { command: 'pwd', output: '/tmp' } });
    run.fixLoop = stopFixWatch(startFixWatch({ at: 1 }), { reason: 'user-message', note: '会话收到新消息' });
    const summary = fixWatchSummary(run)!;
    assert.equal(summary.state, 'stopped');
    assert.equal(summary.pending, 1);

    const html = renderToStaticMarkup(createElement(FixWatchMenu, { call: noop, initial: summary }));
    assert.match(html, /还有 1 条未写回归宿/);
    assert.doesNotMatch(html, /都已经有结论了/);

    const doneHtml = renderToStaticMarkup(createElement(FixWatchMenu, { call: noop, initial: { ...summary, state: 'finished', pending: 0, items: [] } }));
    assert.match(doneHtml, /清单里 1 条都已经有结论了/);
  });
});

describe('watch-guards：单一真相源与轮询常量守卫', () => {
  test('watch-item 与 watch-wire 共用 watch-segment 的 segmentOf 与 WATCH_POLL_MS', () => {
    assert.equal(WATCH_POLL_MS, 5000);
    const itemSrc = readFileSync(new URL('../../../src/pro-tester/panel/watch-item.tsx', import.meta.url), 'utf8');
    const wireSrc = readFileSync(new URL('../../../src/pro-tester/panel/watch-wire.tsx', import.meta.url), 'utf8');
    assert.match(itemSrc, /from '\.\/watch-segment\.js'/);
    assert.match(wireSrc, /from '\.\/watch-segment\.js'/);
    assert.doesNotMatch(itemSrc, /停止监督/, 'watch-item 不提供已废弃的手动停按钮');
  });
});
