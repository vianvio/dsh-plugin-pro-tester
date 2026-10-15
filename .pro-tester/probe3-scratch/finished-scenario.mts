/**
 * 探针 3：走**真实链路**（domain/fix-loop 的 finish 判决 → 摘要 → 芯片 SSR）看用户实际看到的那一行。
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { onTurnStopping, startFixWatch, stopFixWatch } from '../../src/pro-tester/domain/fix-loop.js';
import { fixWatchSummary } from '../../src/pro-tester/domain/fix-watch.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { FixWatchItem } from '../../src/pro-tester/panel/watch-item.js';
import { segmentOf } from '../../src/pro-tester/panel/watch-segment.js';

const textOf = (html: string): string => html.replace(/<[^>]*>/g, '').replace(/&#x27;/g, "'").trim();

const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1', where: 'src/a.ts:10' } as never);
run.fixLoop = startFixWatch({ at: 100 });
// 清单清空 → 宿主那一轮收尾时的真实判决（host/fix-loop.ts:56 的 finish 分支）
run.checklist = { results: { f_a: { status: 'fixed', at: 200 } } };
const decision = onTurnStopping(run, { aborted: false, at: 200 });
console.log('宿主判决:', JSON.stringify(decision));
if (decision.kind !== 'finish') throw new Error('这条路径本该是 finish');
run.fixLoop = stopFixWatch(run.fixLoop, { reason: decision.reason, note: decision.note }, 'finished');

const summary = fixWatchSummary(run)!;
console.log('摘要:', JSON.stringify(summary));
const html = renderToStaticMarkup(createElement(FixWatchItem, { call: async () => summary, initial: summary } as never));
console.log('芯片可见文字:', JSON.stringify(textOf(html)));
console.log('芯片 tooltip(title):', JSON.stringify(/title="([^"]*)"/.exec(html)?.[1]));
console.log('同一份摘要给容器段:', JSON.stringify(segmentOf(summary)));
