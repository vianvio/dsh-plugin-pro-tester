/** 缺口：落点写回 run 失败时，回执把「写回失败」报成了「没能落盘」。断言：文件在盘上就必须给路径。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportFileIo } from '../test/helpers/report-io.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';

test('面板那条路：报告写成功了、只是落点记不回 run → 不许报成「没能落盘」', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'panel-remember-'));
  const blocker = join(mkdtempSync(join(tmpdir(), 'panel-remember-state-')), 'not-a-dir');
  writeFileSync(blocker, 'x'); // store 的父路径是普通文件：mutate 落盘必然失败
  const store = new RunStore(join(blocker, 'run.json'));
  store.set({ ...createRun('落点记不回去', { paths: [], repo }), id: 'r_remember' } as never);
  const deps = { store, storeFor: () => store, log: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo };

  const reply = await handlePanelEndpoint('pro-tester/report', { cwd: repo }, deps as never);
  const saved = (reply.value as { saved?: { path: string; error?: string } }).saved!;
  const file = join(repo, '.pro-tester/reports/r_remember.md');
  assert.equal(existsSync(file), true, '前置条件：文件该写成功');
  assert.equal(readFileSync(file, 'utf8').includes('落点记不回去'), true);
  assert.equal(saved.error, undefined, `报告在盘上、saved 却回了 error=${saved.error}`);
  assert.equal(saved.path, '.pro-tester/reports/r_remember.md', '落点要照常报出来');
});
