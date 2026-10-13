import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../test/helpers/scratch.js';
import { reportFileIo } from '../test/helpers/report-io.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { cleanupProbeArtifacts } from '../src/pro-tester/host/temp-clean.js';
test('「清空」之后：这次 run 的报告文件与 .pro-tester/ 都不该再留在被测仓库里', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'clear-report-'));
  const run = createRun('清空', { paths: [], repo } as never);
  const written = await reportFileIo.write({ run, markdown: '# 报告\n', cwd: repo });
  assert.equal(existsSync(written.path), true, '前置条件：报告先落盘');
  const store = new RunStore(scratchPath(`clear-${Math.random().toString(36).slice(2)}.json`));
  store.set(run);
  await store.persist();
  const reply = await handlePanelEndpoint(
    'pro-tester/clear',
    { sessionId: 's' },
    { store, storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, log: () => undefined, cleanup: cleanupProbeArtifacts } as never,
  );
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  assert.equal(existsSync(written.path), false, `清空之后报告还留在被测仓库里：${written.path}`);
  assert.equal(existsSync(join(repo, '.pro-tester')), false, '清空是"整份 .pro-tester/ 一起清"的时刻');
});
