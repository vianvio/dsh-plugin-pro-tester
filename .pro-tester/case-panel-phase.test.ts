// 面板「复制报告」是读侧动作，却借 markReported 把 run 的阶段推成 done（那是 tester_report 那条路的语义）。
// 跑失败 = 现象被抓住：一次点击之后阶段从「复核」变「完成」，而模型既没拿到报告、时间线也没有那一笔。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { reportFileIo } from '../src/pro-tester/host/report-io.js';
import { panelDeps } from '../test/helpers/panel-deps.js';

test('面板「复制报告」不该把 run 的阶段推到「完成」', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'case-panel-phase-'));
  const deps = panelDeps('case-panel-phase');
  deps.store.set(createRun('复制报告不改阶段', { paths: [] }));
  const run = deps.store.current()!;
  run.scope = { ...run.scope, repo };
  recordFinding(run, { title: '一条材料', kind: 'bug', severity: 'major', area: 'a', cause: 'c(file.ts:1) 那句判断' });
  assert.equal(run.phase, 'verify', '前提：有材料、还没出报告 → 阶段是「复核」');

  const reply = await handlePanelEndpoint('pro-tester/report', { sessionId: 's1', cwd: repo }, { ...deps, reportFile: reportFileIo });
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
  assert.equal(deps.store.current()!.phase, 'verify', '复制只是把文件落盘：不该替模型宣布这次测试走完了');
});
