/** 探针 F：收尾清理 / 「清空」到底动不动报告文件（两份文档都说"清空时整份 .pro-tester/ 一起清"） */
import { existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupProbeArtifacts } from '../../src/pro-tester/host/temp-clean.js';
import { scratchPath } from '../../test/helpers/scratch.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { handlePanelEndpoint } from '../../src/pro-tester/panel-rpc/router.js';
import { reportFileIo } from '../../src/pro-tester/host/report-io.js';

const repo = mkdtempSync(join(tmpdir(), 'probeF-'));
const run = createRun('清空', { paths: [] });
run.scope = { ...run.scope, repo };
const report = await reportFileIo.write({ run, markdown: '# 报告\n', cwd: repo });
mkdirSync(join(repo, '.pro-tester', 'results', run.id), { recursive: true });
writeFileSync(join(repo, '.pro-tester', 'results', run.id, 'draft.json'), '{}');
writeFileSync(join(repo, '.pro-tester', 'f_x.test.mjs'), '// case\n');
console.log('清理前 .pro-tester/ =', readdirSync(join(repo, '.pro-tester')).sort().join(' '));

// 批次收尾（探针跑完那一步）
const batch = await cleanupProbeArtifacts({ scopeRepo: repo, runId: run.id, caseFiles: false });
console.log('批次收尾后 .pro-tester/ =', readdirSync(join(repo, '.pro-tester')).sort().join(' '));
console.log('  报告还在 =', existsSync(report.path), '| removed =', JSON.stringify(batch.removed));

// 「清空」这条真端点
const store = new RunStore(scratchPath(`probeF-${Math.random().toString(36).slice(2)}.json`));
store.set(run);
await store.persist();
const deps = {
  store, storeFor: () => store, subagents: () => undefined, webRecipe: () => '', log: () => undefined, reportFile: reportFileIo,
  cleanup: cleanupProbeArtifacts,
} as never;
const reply = await handlePanelEndpoint('pro-tester/clear', { sessionId: 's' }, deps);
console.log('清空回执 =', JSON.stringify(reply.value));
console.log('清空后 .pro-tester/ 还在吗 =', existsSync(join(repo, '.pro-tester')));
if (existsSync(join(repo, '.pro-tester'))) console.log('  里面 =', readdirSync(join(repo, '.pro-tester')).sort().join(' '));
console.log('报告文件还在吗 =', existsSync(report.path), report.path);
