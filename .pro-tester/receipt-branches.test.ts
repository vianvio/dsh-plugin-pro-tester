/** 缺口：回执里两条分支（一条发现都没有 / 未执行的方向）没人断言过。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../test/helpers/scratch.js';
import { execCtx } from '../test/helpers/exec-ctx.js';
import { reportFileIo } from '../test/helpers/report-io.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';
import { fakeSubagents, findingsPayload } from '../test/helpers/subagents.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';

function harness(cwd: string, subagents?: unknown) {
  const store = new RunStore(scratchPath(`receipt-${Math.random().toString(36).slice(2)}.json`));
  store.set(createRun('回执分支', { paths: ['x'], repo: cwd }));
  const tools = new Map(
    goodTesterTools({ storeFor: () => store, subagents: () => subagents as never, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]),
  );
  return { store, call: async (name: string, args: unknown = {}) => String(await tools.get(name)!.execute(args, execCtx({ cwd }))) };
}

test('一条发现都没有：回执要如实说"一条都没有"，不许报成"报告写完了"', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'receipt-empty-'));
  const { call } = harness(cwd);
  const receipt = await call('tester_report');
  assert.match(receipt, /一条发现都没有/, `空报告的回执要如实说（实际：${receipt.slice(0, 200)}）`);
  assert.doesNotMatch(receipt, /报告写完了/);
});

test('收窄过的那次：回执要把没执行的方向留在结论旁边（收窄的代价不许消失）', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'receipt-narrow-'));
  const fake = fakeSubagents(({ label }) => ({ structured: findingsPayload(label, 'a.txt:1') }));
  const { call } = harness(cwd, fake.seam);
  await call('tester_dispatch', { strategies: ['test-gap'], wait: true });
  const receipt = await call('tester_report');
  assert.match(receipt, /未执行的方向/, `没跑的十个方向要点名写出来（实际：${receipt.slice(0, 400)}）`);
  assert.match(receipt, /架构：分层与依赖/, '点得出名字，不是一句笼统的"有方向没跑"');
});
