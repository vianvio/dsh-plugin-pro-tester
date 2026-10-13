/** 缺口：tester_report 写盘失败那条分支（留痕 + 如实抛 + 不记 done）没有测试。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../test/helpers/scratch.js';
import { execCtx } from '../test/helpers/exec-ctx.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';

test('tester_report：报告写不进盘 → 如实抛、留一行失败、run 不许被记成 done', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'tool-write-fail-'));
  const store = new RunStore(scratchPath(`tool-wf-${Math.random().toString(36).slice(2)}.json`));
  store.set(createRun('写不进盘', { paths: ['src'], repo: cwd }));
  const warns: string[] = [];
  const boom = { write: async () => { throw new Error('disk full'); }, read: async () => undefined };
  const tools = new Map(
    goodTesterTools({
      storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: boom,
      log: () => undefined, logWarn: (message) => warns.push(message),
    }).map((tool) => [tool.name, tool]),
  );
  await assert.rejects(() => tools.get('tester_report')!.execute({}, execCtx({ cwd, sessionId: 's-wf' })), /disk full/);
  assert.ok(warns.some((line) => /报告没能落盘/.test(line)), `写盘失败要留痕（实际：${JSON.stringify(warns)}）`);
  assert.notEqual(store.current()!.phase, 'done', '没落盘就不算交出去：阶段不许推到 done');
});
