/** 探针 4：SSR 下这两个组件各能渲染出什么（判断"这条路径有没有触发方式"）。 */
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';
import { FixWatchMenu } from '../../src/pro-tester/panel/watch-menu.js';

const watching = { state: 'watching', since: 1, nudges: 3, pending: 2, total: 3, items: [{ id: 'f_a', title: '第一条问题', where: 'src/a.ts:10' }] };

test('芯片 SSR：条目列表在 HTML 里吗（默认不展开）', () => {
  const html = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => watching, initial: watching } as never));
  console.log('CHIP_HTML=', html);
  console.log('CHIP_HAS_f_a=', html.includes('f_a'), 'HAS_NUDGE=', html.includes('拦 3'), 'HAS_ITEM_HEAD=', html.includes('还没归宿'));
});

test('芯片 SSR：试图用 initialOpen 打开（当前不存在这个注入点）', () => {
  const html = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => watching, initial: watching, initialOpen: true } as never));
  console.log('CHIP_OPEN_HAS_f_a=', html.includes('f_a'));
});

test('菜单 SSR：只认 call，没有 initial 注入点', () => {
  const html = renderToStaticMarkup(createElement(FixWatchMenu, { call: async () => watching, initial: watching } as never));
  console.log('MENU_HTML=', html);
});
