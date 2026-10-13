import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scratchPath } from '../test/helpers/scratch.js';
import { reportFileIo } from '../test/helpers/report-io.js';
import { testWebRecipe } from '../test/helpers/web-recipe.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
test('cwd 是相对路径时：报告落在会话工作区（被测仓库）里', async () => {
  const appDir = mkdtempSync(join(tmpdir(), 'host-app-')); // 宿主进程目录（desktop/profile 架构下是 app 自己的目录）
  const sessionRepo = mkdtempSync(join(tmpdir(), 'session-repo-'));
  const store = new RunStore(scratchPath(`relative-cwd-${Math.random().toString(36).slice(2)}.json`));
  const tools = new Map(goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((t) => [t.name, t]));
  const exec = { agent: { session: { id: 's', header: { cwd: sessionRepo, delegationDepth: 0 } } }, signal: new AbortController().signal } as never;
  const call = (name: string, args: unknown = {}) => Promise.resolve(tools.get(name)!.execute(args, exec)).then(String);
  const realCwd = process.cwd();
  process.chdir(appDir);
  try {
    await call('tester_run', { title: '相对 cwd', cwd: '.' });
    const receipt = await call('tester_report');
    assert.equal(existsSync(join(sessionRepo, '.pro-tester', 'reports')), true, `报告没落在被测仓库（${sessionRepo}）里；回执说的落点是：${/- 落在：[^\n]*/.exec(receipt)?.[0] ?? '(没有)'}`);
    assert.equal(existsSync(join(appDir, '.pro-tester')), false, '报告落进了宿主进程目录');
  } finally {
    process.chdir(realCwd);
  }
});
