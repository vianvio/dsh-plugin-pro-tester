/** 探针 A2：第一次面板复制写下的那份与 run 的规范渲染差在哪一行 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../../test/helpers/scratch.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { renderReport } from '../../src/pro-tester/reporting/markdown.js';
import { handlePanelEndpoint } from '../../src/pro-tester/panel-rpc/router.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';

const repo = mkdtempSync(join(tmpdir(), 'probeA2-'));
const store = new RunStore(scratchPath(`probeA2-${Math.random().toString(36).slice(2)}.json`));
const run = createRun('面板复制', { paths: [] });
run.scope = { ...run.scope, repo };
store.set(run);
await store.persist();
const deps = { store, storeFor: () => store, subagents: () => undefined, webRecipe: () => '', log: () => undefined, reportFile: reportFileIo } as never;
const r1 = await handlePanelEndpoint('pro-tester/report', { sessionId: 's', cwd: repo }, deps);
const saved = (r1.value as { saved: { path: string } }).saved;
const onDisk = readFileSync(join(repo, saved.path), 'utf8');
const canonical = renderReport(store.current()!);
const dl = onDisk.split('\n'), cl = canonical.split('\n');
for (let i = 0; i < Math.max(dl.length, cl.length); i++) if (dl[i] !== cl[i]) console.log(`第 ${i + 1} 行不同：\n  盘上: ${dl[i]}\n  规范: ${cl[i]}`);
console.log('逐字节相同 =', onDisk === canonical, '| 长度', onDisk.length, canonical.length);
