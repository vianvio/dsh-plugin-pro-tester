/** C1：报告内容更新之后，抬头「生成时间」必须指向真正写出来的那一次（今天永远停在第一版）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../../test/helpers/scratch.js';
import { execCtx } from '../../test/helpers/exec-ctx.js';
import { reportFileIo } from '../../test/helpers/report-io.js';
import { testWebRecipe } from '../../test/helpers/web-recipe.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../../src/pro-tester/tools/index.js';

test('报告刷新之后：抬头那份时间与 reportAt 要前进到这一版写出来的时刻', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'report-time-'));
  const store = new RunStore(scratchPath(`report-time-${Math.random().toString(36).slice(2)}.json`));
  const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]));
  const ctx = execCtx({ cwd });
  const call = (name: string, args: unknown = {}) => Promise.resolve(tools.get(name)!.execute(args, ctx)).then(String);

  await call('tester_run', { title: '两次报告' });
  await call('tester_finding', { title: '第一条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
  const receipt1 = await call('tester_report');
  const first = store.current()!.reportWrittenAt!;
  assert.ok(first, '前置条件：第一版报告要记下抬头时间');

  await new Promise((resolve) => setTimeout(resolve, 1100));
  await call('tester_finding', { title: '第二条', kind: 'bug', severity: 'major', area: 'a', cause: 'c', command: 'pwd', output: '/tmp' });
  const receipt2 = await call('tester_report');

  const run = store.current()!;
  assert.match(receipt2, /覆盖了上一版/, '内容变了：文件被覆盖（回执要说出来）');
  assert.match(readFileSync(run.reportPath!, 'utf8'), /第二条/, '盘上那份是新内容');
  assert.ok(run.reportWrittenAt! > first, `第二版报告的抬头时间必须前进（实际停在 ${new Date(run.reportWrittenAt!).toISOString()}，第一版是 ${new Date(first).toISOString()}）`);
  assert.match(readFileSync(run.reportPath!, 'utf8'), new RegExp(new Date(run.reportWrittenAt!).toISOString()), '文件里的生成时间与 run 记的是同一个值');
  assert.doesNotMatch(receipt1, /覆盖了上一版/, '第一次落地没有上一版');
});
