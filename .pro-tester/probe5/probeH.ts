/** 探针 H：显式传相对 cwd（模型常写的 "." / "app"）时，报告落在哪儿？
 *  契约（domain/report-file.ts）："它落在**范围根**而不是会话工作区：报告跟着被测仓库走"。*/
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../../test/helpers/scratch.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../../src/pro-tester/tools/index.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';

const appDir = mkdtempSync(join(tmpdir(), 'host-app-'));   // 冒充"宿主进程目录"（desktop/profile 架构下是 app 自己的目录）
const sessionCwd = mkdtempSync(join(tmpdir(), 'session-repo-')); // 这次调用的会话工作区（真仓库）
process.chdir(appDir);
console.log('宿主进程目录 =', process.cwd());
console.log('会话工作区   =', sessionCwd);

const store = new RunStore(scratchPath(`probeH-${Math.random().toString(36).slice(2)}.json`));
const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: () => '', reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]));
const exec = { agent: { session: { id: 's', header: { cwd: sessionCwd, delegationDepth: 0 } } }, signal: new AbortController().signal } as never;
const call = (name: string, args: unknown = {}) => Promise.resolve(tools.get(name)!.execute(args, exec)).then(String);

const opened = JSON.parse(await call('tester_run', { title: '相对 cwd', cwd: '.' })) as { cwd?: string; scope?: { repo?: string } };
console.log('tester_run 回执里的 cwd =', JSON.stringify(opened).slice(0, 200));
const receipt = await call('tester_report');
console.log('回执里的落点 =', /\*\*落在：`([^`]+)`/.exec(receipt.replace(/\n/g, ' '))?.[1] ?? '(没匹配到)');
const run = store.current()!;
console.log('run.scope.repo =', JSON.stringify(run.scope.repo));
console.log('run.reportPath =', run.reportPath);
console.log('报告在会话工作区里吗 =', existsSync(join(sessionCwd, '.pro-tester')));
console.log('报告在宿主进程目录里吗 =', existsSync(join(appDir, '.pro-tester')));
console.log('宿主进程目录下 =', existsSync(join(appDir, '.pro-tester')) ? readdirSync(join(appDir, '.pro-tester')).join(' ') : '(无)');
