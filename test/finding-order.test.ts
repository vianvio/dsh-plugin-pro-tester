/**
 * 发现列表的顺序由 `at` 决定——**材料不显式给时间戳，顺序就会落到 locale 的汉字排序上**。
 *
 * 这条测试是踩出来的（真发现 f_6760dd1c）：`panel-finding-filters` 的材料连着 `recordFinding`
 * 四次，四条挤在同一毫秒里，于是排序退化成 `title.localeCompare(...)`——本机 locale 下汉字按拼音排
 * （一=yi、二=er、四=si）得到 [二, 四, 一]，与写死的期望序不符。同一份代码我先看它全绿（302 条那次），
 * 40 分钟后又看它红。**测试材料自己没定死的东西，断言里不许出现。**
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { recordFinding } from '../src/pro-tester/persistence/mutations.js';
import type { Run } from '../src/pro-tester/domain/types.js';

const TITLES = ['一号：用例抓住了现象', '二号：只读过代码', '三号：已经移除的那条', '四号：用例跑通过了'];

/** 面板画列表时用的那一步（`at` 相同时才轮到标题）。 */
const order = (run: Run): string[] =>
  [...run.findings].sort((left, right) => left.at - right.at || left.title.localeCompare(right.title)).map((item) => item.title);

const record = (run: Run, at: number): void => {
  for (const title of TITLES) {
    recordFinding(run, { title, kind: 'bug', severity: 'minor', area: 'a', cause: 'c', source: 'host' }, at);
  }
};

test('显式给 at：顺序就是记下的顺序（反复跑不会变）', () => {
  const run = EMPTY_RUN('run_order', '顺序', { paths: [], targets: [] });
  TITLES.forEach((title, index) => {
    recordFinding(run, { title, kind: 'bug', severity: 'minor', area: 'a', cause: 'c', source: 'host' }, 1_000 + index);
  });
  assert.deepEqual(order(run), TITLES, '一条一条记下的顺序必须就是画出来的顺序');
});

test('同一毫秒：顺序会落到 locale 上——这正是材料必须避开的那种', () => {
  const run = EMPTY_RUN('run_order2', '同毫秒', { paths: [], targets: [] });
  record(run, 2_000);
  assert.notDeepEqual(order(run), TITLES, '同毫秒时顺序由 locale 决定（一二三四 排成 二四一三）—— 材料省掉 at 就会踩到它');
  // 而且它是**确定的**（同样的输入永远同样的序）：所以这条坑不会天天红，只会在"记这四条跨过了毫秒"
  // 的那次红——正是最难查的那种（我这次就撞上了：同一份代码先绿后红）。
  const again = EMPTY_RUN('run_order4', '同毫秒', { paths: [], targets: [] });
  record(again, 2_000);
  assert.deepEqual(order(again), order(run), '同毫秒这个分支是确定性的：排序交给 locale');
});
