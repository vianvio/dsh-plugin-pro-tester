/**
 * 探针 3 的对比脚本：对**同一份输入**分别问"兜底芯片（watch-item.tsx）"与"容器段（watch-segment.ts）"，
 * 把两边给出来的东西打出来，人工/断言对照。
 *
 * 芯片走 SSR（`initial*` 就是它此刻的状态），段走纯函数 `segmentOf`——两条路是同一份摘要的两个视图。
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { segmentOf } from '../../src/pro-tester/panel/watch-segment.js';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';

const textOf = (html: string): string =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .trim();

interface ProbeCase {
  name: string;
  summary: Record<string, unknown> | null;
  broken: string;
  seenFix: boolean;
}

const watching = { state: 'watching', since: 1, nudges: 2, pending: 2, total: 3, items: [{ id: 'f_a', title: '第一条', where: 'a.ts:1' }] };
const finished = { state: 'finished', since: 1, nudges: 0, pending: 0, total: 3, items: [], stopReason: 'all-resolved', note: '清单里每条都有归宿' };
const stoppedKnown = { state: 'stopped', since: 1, nudges: 0, pending: 1, total: 3, items: [], stopReason: 'user-message', note: '用户又说话了' };
const stoppedUnknown = { state: 'stopped', since: 1, nudges: 0, pending: 1, total: 3, items: [], stopReason: 'disabled', note: '这次不该动手' };
const stoppedBare = { state: 'stopped', since: 1, nudges: 0, pending: 1, total: 3, items: [] };

const cases: ProbeCase[] = [
  { name: '没修复 + 读得到（空摘要）', summary: null, broken: '', seenFix: false },
  { name: '没修复 + 读失败（没见过修复）', summary: null, broken: '宿主半没有上线（Unknown endpoint）', seenFix: false },
  { name: '见过修复 + 读失败', summary: null, broken: '宿主半没有上线（Unknown endpoint）', seenFix: true },
  { name: '修复中', summary: watching, broken: '', seenFix: true },
  { name: '修复完成（带 note）', summary: finished, broken: '', seenFix: true },
  { name: '已停：已知原因', summary: stoppedKnown, broken: '', seenFix: true },
  { name: '已停：**认不出的**原因 + note', summary: stoppedUnknown, broken: '', seenFix: true },
  { name: '已停：既没原因也没 note', summary: stoppedBare, broken: '', seenFix: true },
];

const rows = cases.map((one) => {
  const html = renderToStaticMarkup(
    createElement(FixWatchItem, {
      call: async () => one.summary,
      initial: one.summary,
      initialBroken: one.broken,
      initialSeenFix: one.seenFix,
    } as never),
  );
  const chip = textOf(html);
  const segment = segmentOf(one.summary as never, one.broken, one.seenFix);
  const chipShows = chip !== '';
  const segmentShows = segment !== undefined;
  return {
    case: one.name,
    芯片显示: chipShows ? chip : '(不显示)',
    段显示: segment ? `${segment.label} / ${String(segment.status)} [tone=${segment.tone}]` : '(不注册段)',
    显示与否一致: chipShows === segmentShows ? '一致' : '**分叉**',
  };
});

console.log(JSON.stringify(rows, null, 2));
