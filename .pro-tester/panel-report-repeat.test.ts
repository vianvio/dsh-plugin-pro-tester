/** 缺口：面板「复制报告」连点两次这条真路径没人测过。断言正确行为：内容没变就不重写。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../test/helpers/scratch.js';
import { reportFileIo } from '../test/helpers/report-io.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun, recordFinding } from '../src/pro-tester/persistence/mutations.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';

test('面板「复制报告」点两次：第二次内容一字不差 → 不重写、不说「覆盖了上一版」', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'panel-repeat-'));
  const store = new RunStore(scratchPath(`panel-repeat-${Math.random().toString(36).slice(2)}.json`));
  store.set(createRun('面板复制两次', { paths: ['x'], repo: cwd }) as never);
  recordFinding(store.current()!, { title: '一条发现', kind: 'bug', severity: 'major', area: 'a', cause: 'c', source: 'host', evidence: { command: 'pwd', output: '/tmp' } });
  await store.persist();
  const deps = { store, storeFor: () => store, log: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo };

  const first = await handlePanelEndpoint('pro-tester/report', { cwd }, deps as never);
  const saved1 = (first.value as { saved?: { path: string; error?: string } }).saved!;
  assert.ok(saved1?.path && !saved1.error, `第一次就该落盘：${saved1?.error ?? '没有 saved'}`);
  const file = join(cwd, saved1.path);
  const bytes1 = readFileSync(file, 'utf8');
  const mtime1 = statSync(file).mtimeMs;

  const second = await handlePanelEndpoint('pro-tester/report', { cwd }, deps as never);
  const saved2 = (second.value as { saved?: { unchanged: boolean; replaced: boolean } }).saved!;
  assert.equal(saved2.unchanged, true, `第二次内容没变，却重写了（replaced=${saved2.replaced}）`);
  assert.equal(saved2.replaced, false, '第二次不该说「覆盖了上一版」');
  assert.equal(readFileSync(file, 'utf8'), bytes1, '抬头时间跟着点击次数变：盘上那份被改了');
  assert.equal(statSync(file).mtimeMs, mtime1, '第二次不该重写文件');
});
