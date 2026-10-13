import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { reportFileIo } from '../src/pro-tester/host/report-io.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { scratchPath } from '../test/helpers/scratch.js';
import { execCtx } from '../test/helpers/exec-ctx.js';
import { fakeParent } from '../test/helpers/subagents.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';

async function setup() {
  const repo = mkdtempSync(join(tmpdir(), 'report-panel-'));
  const store = new RunStore(scratchPath('panel-' + Math.random().toString(36).slice(2) + '.json'));
  const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]));
  await tools.get('tester_run').execute({ title: '面板复制报告', paths: ['src'] }, execCtx({ cwd: repo }));
  await tools.get('tester_finding').execute({ title: '一条发现', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' }, execCtx({ cwd: repo }));
  const deps = { storeFor: () => store, subagents: undefined, log: () => undefined, logWarn: () => undefined, reportFile: reportFileIo, webRecipe: testWebRecipe, resolveParent: () => fakeParent(), notifyMainSession: () => ({ ok: true }), sessionCwd: () => repo };
  return { store, repo, deps, click: () => handlePanelEndpoint('pro-tester/report', { sessionId: 's1', cwd: repo }, deps), report: (cwd) => tools.get('tester_report').execute({}, execCtx({ cwd })) };
}

test('面板「复制报告」改了 run 的报告时刻，就必须在时间线里留一笔', async () => {
  const { store, click } = await setup();
  assert.equal(store.current().phase, 'verify', '点之前是「验证」');
  await click();
  const run = store.current();
  const timeline = run.events.filter((event) => event.message.includes('生成了报告'));
  assert.ok(run.reportAt === undefined || timeline.length > 0, 'reportAt=' + String(run.reportAt) + ' phase=' + run.phase + '，时间线里 0 条');
});