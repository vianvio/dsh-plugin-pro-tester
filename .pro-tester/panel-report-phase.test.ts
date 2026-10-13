/** 缺口：面板点一次「复制报告」会把阶段推到 done 却不留痕。断言 run 自己的不变量：done 必有那一笔。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../test/helpers/scratch.js';
import { reportFileIo } from '../test/helpers/report-io.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';

test('面板「复制报告」推到 done 就必有那一笔：reportAt 不许凭空出现', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'panel-phase-'));
  const store = new RunStore(scratchPath(`panel-phase-${Math.random().toString(36).slice(2)}.json`));
  store.set(createRun('只点复制', { paths: ['x'], repo }) as never);
  recordFinding(store.current()!, { title: '一条发现', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host', evidence: { command: 'pwd', output: '/tmp' } });
  await store.persist();
  assert.equal(store.current()!.phase, 'verify', '前置条件：还没出报告时阶段不是 done');

  const deps = { store, storeFor: () => store, log: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo };
  await handlePanelEndpoint('pro-tester/report', { cwd: repo }, deps as never);
  const after = store.current()!;
  assert.equal(
    after.phase !== 'done' || after.events.some((event) => /生成了报告/.test(event.message)),
    true,
    `阶段被推到 done（reportAt=${after.reportAt}）、时间线却是空的："过程要看得见"不成立`,
  );
});
