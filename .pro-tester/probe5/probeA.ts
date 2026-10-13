/** 探针 A：面板「复制报告」到底改了什么？ */
import { mkdtempSync, existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../../test/helpers/scratch.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { renderReport } from '../../src/pro-tester/reporting/markdown.js';
import { handlePanelEndpoint } from '../../src/pro-tester/panel-rpc/router.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';

const repo = mkdtempSync(join(tmpdir(), 'probeA-repo-'));
const store = new RunStore(scratchPath(`probeA-${Math.random().toString(36).slice(2)}.json`));
const run = createRun('面板复制', { paths: [] });
run.scope = { ...run.scope, repo };
run.findings.push({ id: 'f_1', title: '一条发现', kind: 'bug', severity: 'major', area: 'a', cause: 'c', repro: ['pwd'], evidenceIds: [], createdAt: Date.now() } as never);
store.set(run);
await store.persist();
console.log('复制前：phase =', run.phase, '| reportAt =', run.reportAt, '| reportPath =', run.reportPath, '| events =', run.events.length);

const deps = { store, storeFor: () => store, subagents: () => undefined, webRecipe: () => '', log: () => undefined, reportFile: reportFileIo } as never;
const r1 = await handlePanelEndpoint('pro-tester/report', { sessionId: 's', cwd: repo }, deps);
const cur = store.current()!;
const saved = (r1.value as { saved?: { path: string; unchanged: boolean; replaced: boolean; bytes: number } }).saved;
const file = join(repo, saved!.path);
console.log('复制后：phase =', cur.phase, '| reportAt =', cur.reportAt, '| reportWrittenAt =', cur.reportWrittenAt);
console.log('        reportPath =', cur.reportPath);
console.log('        events =', cur.events.length, JSON.stringify(cur.events.map((e) => e.message)));
console.log('文件存在 =', existsSync(file), '| 字节 =', existsSync(file) ? statSync(file).size : -1);
console.log('saved =', JSON.stringify(saved));
console.log('盘上那份 === renderReport(run) ?', readFileSync(file, 'utf8') === renderReport(cur));

// 第二次点「复制报告」
const r2 = await handlePanelEndpoint('pro-tester/report', { sessionId: 's', cwd: repo }, deps);
const cur2 = store.current()!;
console.log('第二次：saved =', JSON.stringify((r2.value as { saved?: unknown }).saved));
console.log('        文件 === renderReport(run) ?', readFileSync(file, 'utf8') === renderReport(cur2));
console.log('        reportWrittenAt 变了吗 =', cur2.reportWrittenAt !== cur.reportWrittenAt);
