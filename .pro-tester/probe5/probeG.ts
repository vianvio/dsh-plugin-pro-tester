/** 探针 G：报告内容更新之后，抬头「生成时间」与 reportAt / reportWrittenAt 会不会跟着更新？
 *  契约（persistence/mutations.ts 的 markReported 注释 + reporting/markdown.ts）：
 *  "reportAt 与抬头那份 reportWrittenAt 只在这时（真的重写了一份新报告）更新——报告是哪一刻生成的
 *   要指向它真正被写出来的那一次"。 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../../test/helpers/scratch.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../../src/pro-tester/tools/index.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';

const repo = mkdtempSync(join(tmpdir(), 'probeG-'));
const store = new RunStore(scratchPath(`probeG-${Math.random().toString(36).slice(2)}.json`));
const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: () => '', reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]));
const exec = { agent: { session: { id: 's', header: { cwd: repo, delegationDepth: 0 } } }, signal: new AbortController().signal } as never;
const call = (name: string, args: unknown = {}) => Promise.resolve(tools.get(name)!.execute(args, exec)).then(String);
const header = (file: string) => readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('- 生成时间：'));

await call('tester_run', { title: '两次报告' });
await call('tester_finding', { title: '第一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
await call('tester_report');
const first = store.current()!;
console.log('第 1 版：reportWrittenAt =', first.reportWrittenAt, '| 文件抬头:', header(first.reportPath!));

await new Promise((r) => setTimeout(r, 1200)); // 真实经过一段时间，再改内容
await call('tester_finding', { title: '第二条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
const receipt2 = await call('tester_report');
const second = store.current()!;
console.log('第 2 版：reportWrittenAt =', second.reportWrittenAt, '| reportAt =', second.reportAt, '| 文件抬头:', header(second.reportPath!));
console.log('文件里有第二条吗 =', readFileSync(second.reportPath!, 'utf8').includes('第二条'));
console.log('回执说覆盖了上一版 =', /覆盖了上一版/.test(receipt2));
console.log('时间前进了吗 =', second.reportWrittenAt! > first.reportWrittenAt!, `（差 ${second.reportWrittenAt! - first.reportWrittenAt!} ms）`);
console.log('文件抬头 === 现在这一刻吗 =', header(second.reportPath!)!.includes(new Date().toISOString().slice(0, 16)));
