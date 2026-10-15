/**
 * 缺口用例：`test/fix-watch.test.ts` 那条测试的标题说"盯着时显示…**并把没归宿的条目列出来**"，
 * 但它一条断言都没碰过条目列表（只查了 修复中 / 剩 2/3 / 没有停止监督按钮）；而展开面板在 SSR 下
 * 根本渲染不出来（`open` 默认 false，组件没有 `initialOpen` 这种注入点），所以那条路径是 0 覆盖。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';

const watching = { state: 'watching', since: 1, nudges: 3, pending: 2, total: 3, items: [{ id: 'f_a', title: '第一条问题', where: 'src/a.ts:10' }] };

test('芯片的展开面板要能被渲染出来（有测试注入点），并且真的列出没归宿的条目', () => {
  const html = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => watching, initial: watching, initialOpen: true } as never));
  assert.match(html, /f_a/, '标题承诺的"把没归宿的条目列出来"要能被断言到');
  assert.match(html, /第一条问题/);
});
