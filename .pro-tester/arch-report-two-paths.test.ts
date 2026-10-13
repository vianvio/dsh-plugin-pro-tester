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

test('两条入口落盘的报告都必须等于 run 的渲染（面板那条会先红）', async () => {
  const { store, deps, click, report, repo } = await setup();
  const panel = await click();
  assert.equal(panel.ok, true, JSON.stringify(panel));
  let run = store.current();
  assert.equal(readFileSync(run.reportPath, 'utf8'), renderReport(run), '面板「复制报告」落盘那份');
  await report(repo);
  run = store.current();
  assert.equal(readFileSync(run.reportPath, 'utf8'), renderReport(run), 'tester_report 落盘那份');
});