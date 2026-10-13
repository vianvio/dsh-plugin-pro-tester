/** 缺口：新增的 reportPath / reportWrittenAt 的读盘重放与坏形状兜底没有测试。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../test/helpers/scratch.js';
import { execCtx } from '../test/helpers/exec-ctx.js';
import { reportFileIo } from '../test/helpers/report-io.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { normalizeRun } from '../src/pro-tester/persistence/normalize.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';

test('出过报告之后重开一次：reportPath / reportWrittenAt 还在（增量重放要带回来）', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'path-persist-'));
  const file = scratchPath(`path-persist-${Math.random().toString(36).slice(2)}.json`);
  const store = new RunStore(file);
  const tools = new Map(
    goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]),
  );
  const ctx = execCtx({ cwd });
  await tools.get('tester_run')!.execute({ title: '重开一次', paths: ['x'] }, ctx);
  await tools.get('tester_report')!.execute({}, ctx);
  const before = store.current()!;
  assert.ok(before.reportPath, '前置条件：出报告要记下落点');

  const reopened = new RunStore(file);
  await reopened.load(true);
  assert.equal(reopened.current()!.reportPath, before.reportPath, 'reportPath 读盘重放之后丢了');
  assert.equal(reopened.current()!.reportWrittenAt, before.reportWrittenAt, 'reportWrittenAt 读盘重放之后丢了');
});

test('形状不合规的落点当"没记下来"：不抛、也不留半个字段', () => {
  const base = createRun('形状不合规', { paths: [] }) as unknown as Record<string, unknown>;
  const normalized = normalizeRun({ ...base, reportPath: 123, reportWrittenAt: 'x' } as never);
  assert.equal(normalized.reportPath, undefined, '数字不是路径：当没记下来');
  assert.equal(normalized.reportWrittenAt, undefined, '字符串不是时刻：当没记下来');
  assert.equal(normalizeRun({ ...base, reportPath: '   ' } as never).reportPath, undefined, '空白路径等于没记');
});
