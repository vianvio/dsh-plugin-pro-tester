/** 缺口④：芯片只被渲染过 watching 一帧（test/fix-watch.test.ts:82 只断言 /剩 2\/3/，用例名里的「拦 K」
 * 没有断言）；停了/完成了的人话头（panel/watch-item.tsx:62-65）零断言。覆盖率：66.95% 行 / 33.33% 函数。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';

const summary = (over: Record<string, unknown>) => ({
  state: 'watching', since: 1, nudges: 2, pending: 2, total: 3,
  items: [{ id: 'f_a', title: '第一条问题', where: 'src/a.ts:10' }], note: '备注', ...over,
});
const render = (over: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(FixWatchItem, { call: async () => null, initial: summary(over) } as never));

test('芯片：进行中要显示「剩 N/M · 拦 K」（K 是用例名里承诺过、却没人断言的那一段）', () => {
  const html = render({});
  assert.match(html, /剩 2\/3/);
  assert.match(html, /拦 2/, '拦了几次（nudges）要显示出来');
});

test('芯片：停了 / 完成了显示人话标签，不是代码、也不是空白', () => {
  const stopped = render({ state: 'stopped', stopReason: 'user-message' });
  assert.match(stopped, /修复已停/);
  assert.match(stopped, /修复已暂停（你在会话里发了消息）/);
  assert.doesNotMatch(stopped, /user-message/, '不能把代码显示给用户');
  const finished = render({ state: 'finished', stopReason: 'all-resolved' });
  assert.match(finished, /修复完成/);
});
