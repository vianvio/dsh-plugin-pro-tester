// 面板「复制报告」与 tester_report 承诺"同一份内容、同一个落点"：跑失败 = 现象被抓住（盘上那份与 run 的渲染不是同一份）。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { renderReport } from '../src/pro-tester/reporting/markdown.js';
import { reportFileIo } from '../src/pro-tester/host/report-io.js';
import { panelDeps } from '../test/helpers/panel-deps.js';

test('面板「复制报告」落盘之后：盘上那份必须与 run 的渲染逐字节相同', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'case-two-owners-'));
  const deps = panelDeps('case-two-owners');
  deps.store.set(createRun('同一份交付物', { paths: [] }));
  deps.store.current()!.scope = { ...deps.store.current()!.scope, repo };
  // 让"渲染那一刻"与"把落点记回 run 那一刻"必然落在不同毫秒（真实现里隔着一次 mkdir + writeFile）。
  const realNow = Date.now; let clock = 1_700_000_000_000; Date.now = () => (clock += 7);
  try {
    const reply = await handlePanelEndpoint('pro-tester/report', { sessionId: 's1', cwd: repo }, { ...deps, reportFile: reportFileIo });
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
  } finally { Date.now = realNow; }
  const run = deps.store.current()!;
  assert.equal(await reportFileIo.read({ run, cwd: repo }), renderReport(run), '盘上那份必须与 run 的渲染一致');
});
