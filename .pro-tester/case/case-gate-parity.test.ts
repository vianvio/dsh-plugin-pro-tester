import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';
import { segmentOf } from '../../src/pro-tester/panel/watch-segment.js';

const WATCHING = { state: 'watching', since: 1, nudges: 0, pending: 1, total: 2, items: [{ id: 'f_a', title: 'A' }] } as never;

test('「读失败只在见过修复之后才算故障」有两个所有者：逐种组合跑两遍，结论必须一致', () => {
  const combos = [
    { summary: null, broken: '', seenFix: false },
    { summary: null, broken: '宿主没上线', seenFix: false },
    { summary: null, broken: '宿主没上线', seenFix: true },
    { summary: WATCHING as never, broken: '', seenFix: true },
  ];
  for (const combo of combos) {
    const segment = segmentOf(combo.summary, combo.broken, combo.seenFix);
    const html = renderToStaticMarkup(createElement(FixWatchItem, {
      call: async () => combo.summary, initial: combo.summary, initialBroken: combo.broken, initialSeenFix: combo.seenFix,
    } as never));
    console.log('SEG=', segment ? segment.label : 'undefined', 'CHIP_EMPTY=', html === '', 'COMBO=', JSON.stringify({ broken: combo.broken, seenFix: combo.seenFix, watching: combo.summary !== null }));
    assert.equal(segment === undefined, html === '', '两个所有者对同一个状态给出了不同结论');
  }
});
