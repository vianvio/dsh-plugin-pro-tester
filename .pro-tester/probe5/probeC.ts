/** 探针 C：出报告记下的落点与抬头时间，能不能从盘上读回来（增量重放） */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../../test/helpers/scratch.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../../src/pro-tester/tools/index.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';

const repo = mkdtempSync(join(tmpdir(), 'probeC-'));
const path = scratchPath(`probeC-${Math.random().toString(36).slice(2)}.json`);
const store = new RunStore(path);
const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: () => '', reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]));
const exec = { agent: { session: { id: 's', header: { cwd: repo, delegationDepth: 0 } } }, signal: new AbortController().signal } as never;
const call = (name: string, args: unknown = {}) => Promise.resolve(tools.get(name)!.execute(args, exec)).then(String);
await call('tester_run', { title: '重放' });
await call('tester_finding', { title: '一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
await call('tester_report');
const before = store.current()!;
console.log('落盘前：reportPath =', before.reportPath);
console.log('        reportWrittenAt =', before.reportWrittenAt, '| reportAt =', before.reportAt, '| phase =', before.phase);

// 新进程形状：换一个 RunStore 实例，从盘上读回来
const reloaded = new RunStore(path);
const back = await reloaded.load(true);
console.log('读回后：reportPath =', back?.reportPath);
console.log('        reportWrittenAt =', back?.reportWrittenAt, '| reportAt =', back?.reportAt, '| phase =', back?.phase);
console.log('一致 =', back?.reportPath === before.reportPath && back?.reportWrittenAt === before.reportWrittenAt);
console.log('盘上 === 读回后的渲染 =', readFileSync(back!.reportPath!, 'utf8') === (await import('../../src/pro-tester/reporting/markdown.js')).renderReport(back!));
