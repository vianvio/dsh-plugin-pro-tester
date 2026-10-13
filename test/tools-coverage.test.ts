/**
 * `tester_coverage` 的用例清单分支：新增 / 整合 / 淘汰，以及场景侧的"不需要就不记录"。
 *
 * 这条补的是工具层未覆盖的那几段（新增源码带来的分母增长，得靠真断言补回来）：
 * 用例进清单时**必须有目的**、淘汰是标记不是删除、被标"不需要"的场景从源头不收。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';
import { fakeParent } from './helpers/subagents.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { reportFileIo } from './helpers/report-io.js';
import { loadGovernance } from '../src/pro-tester/persistence/governance-store.js';

async function harness(): Promise<{ repo: string; tool: (args: unknown) => Promise<any> }> {
  const repo = mkdtempSync(join(tmpdir(), 'tools-cov-'));
  const store = new RunStore(scratchPath(`tools-cov-${Math.random().toString(36).slice(2)}.json`));
  const tools = new Map(
    goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => undefined }).map((tool) => [tool.name, tool]),
  );
  const exec = { agent: { ...fakeParent(), session: { id: 's', header: { cwd: repo } } }, signal: new AbortController().signal } as never;
  return { repo, tool: async (args) => JSON.parse(String(await tools.get('tester_coverage')!.execute(args as never, exec))) };
}

test('用例清单：新增要有目的、整合只改给了的字段、淘汰是标记（文件由落盘那一步清）', async () => {
  const { repo, tool } = await harness();
  // 没有目的 → 拒收（说不清目的的用例就是维护负担）
  await assert.rejects(() => tool({ cases: [{ kind: 'unit', code: 'assert.ok(1)' }] }), /都要有 purpose/);

  const added = await tool({ cases: [{ kind: 'unit', purpose: '防止 A 回归', code: 'assert.ok(1)' }] });
  assert.equal(added.cases.unit, 1, '带目的与代码的用例进清单');
  const { state } = await loadGovernance(repo);
  const id = state.cases[0]!.id;
  assert.equal(state.cases[0]!.status, 'new', '新增默认"待整合"');

  const kept = await tool({ cases: [{ id, purpose: '防止 A 与 B 回归', status: 'kept' }] });
  assert.deepEqual(kept.updated, [id], '整合：按 id 更新已存在的条目');
  const after = (await loadGovernance(repo)).state.cases[0]!;
  assert.equal(after.purpose, '防止 A 与 B 回归');
  assert.equal(after.status, 'kept');
  assert.equal(after.code, 'assert.ok(1)', '没给 code 就不动它（只改状态/目的）');

  const dropped = await tool({ drop: [id] });
  assert.deepEqual(dropped.droppedCases, [id]);
  assert.equal((await loadGovernance(repo)).state.cases[0]!.status, 'dropped', '淘汰是标记：清单里留一条墓碑（文件在落盘时被清掉）');
  assert.deepEqual((await tool({ drop: ['case_不存在'] })).droppedCases ?? [], [], '淘汰不存在的 id：什么也不做');
});

test('场景侧：「不需要」从源头就不收；覆盖率没有命令就拒收', async () => {
  const { repo, tool } = await harness();
  const only = await tool({ scenarios: [{ name: '没人要的场景', status: 'rejected' }] });
  assert.deepEqual(only.added, [], '标"不需要"的新场景不记录');
  assert.equal((await loadGovernance(repo)).state.scenarios.length, 0);

  await assert.rejects(() => tool({ e2e: 0.8, total: 0.9 }), /必须带 command/, '没有命令的覆盖率不是证据');
  // schema 只收数字（`'90%'` 这种字符串写法在 domain 层仍然认，见 governance.test.ts）。
  const measured = await tool({ e2e: 80, total: 90, command: 'npx c8 npm test', output: '80 / 90' });
  assert.equal(measured.coverage.e2e, '80%', '80 当作百分数（不许算成 8000%）');
  assert.equal(measured.verdicts.e2e, '80% ≥ 70%');
});
