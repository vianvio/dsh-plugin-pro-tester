/** 探针 B：tester_report 声称并发安全（isConcurrencySafe: true）——同一次里并发调两次会怎样 */
import { scratchPath } from '../../test/helpers/scratch.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../../src/pro-tester/tools/index.js';
import { renderReport } from '../../src/pro-tester/reporting/markdown.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = mkdtempSync(join(tmpdir(), 'probeB-'));
const store = new RunStore(scratchPath(`probeB-${Math.random().toString(36).slice(2)}.json`));
const logs: string[] = [];
const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: () => '', reportFile: reportFileIo, log: (m, d) => logs.push(`${m} ${JSON.stringify(d)}`) }).map((t) => [t.name, t]));
const exec = { agent: { session: { id: 's', header: { cwd: repo, delegationDepth: 0 } } }, signal: new AbortController().signal } as never;
const call = (name: string, args: unknown = {}) => Promise.resolve(tools.get(name)!.execute(args, exec)).then(String);
console.log('isConcurrencySafe(tester_report) =', tools.get('tester_report')!.isConcurrencySafe?.({} as never));
await call('tester_run', { title: '并发出报告' });
await call('tester_finding', { title: '一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
const [a, b] = await Promise.all([call('tester_report'), call('tester_report')]);
const cur = store.current()!;
const reportEvents = cur.events.filter((e) => e.message.startsWith('生成了报告'));
console.log('时间线里「生成了报告」的条数 =', reportEvents.length);
console.log('两次回执相同 =', a === b);
console.log('reportPath =', cur.reportPath);
console.log('盘上 === renderReport(run) =', readFileSync(cur.reportPath!, 'utf8') === renderReport(cur));
console.log('交付日志:', logs.filter((l) => l.includes('报告已交付')).length, '条');
