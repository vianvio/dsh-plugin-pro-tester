// @purpose 端到端场景 sc_cwd：不同会话按会话工作区隔离 run 与仓库扫描，不带 cwd 时自动反查会话目录并在空手而归时给出诊断
// @scenario sc_cwd
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/session-cwd-repos.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../../../test/helpers/scratch.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { RunStores } from '../../../src/pro-tester/persistence/stores.js';
import { goodTesterTools } from '../../../src/pro-tester/tools/index.js';
import { makeRepo } from '../../../test/helpers/git-repo.js';
import { testWebRecipe } from '../../../test/helpers/web-recipe.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';

test('sc_cwd：面板按 sessionId 反查工作区扫描仓库，两会话状态完全隔离', async () => {
  const repoA = makeRepo();
  repoA.write('a.txt', 'alpha\n');
  repoA.commit('init a');
  const repoB = makeRepo();
  repoB.write('b.txt', 'beta\n');
  repoB.commit('init b');
  repoB.write('b.txt', 'beta-dirty\n');

  const cwds = new Map([['s-alpha', repoA.root], ['s-beta', repoB.root]]);
  const stores = new RunStores();
  const deps = {
    storeFor: (sid?: string) => stores.for(sid),
    sessionCwd: (sid?: string) => (sid ? cwds.get(sid) : undefined),
    subagents: undefined,
    log: () => undefined,
  };

  // 不带 cwd，仅带 sessionId 调 pro-tester/repos
  const scanA = await handlePanelEndpoint('pro-tester/repos', { sessionId: 's-alpha' }, deps as never);
  const scanB = await handlePanelEndpoint('pro-tester/repos', { sessionId: 's-beta' }, deps as never);
  assert.equal(scanA.ok, true);
  assert.equal(scanB.ok, true);
  assert.equal(realpathSync((scanA.value as { repos: { root: string }[] }).repos[0]!.root), realpathSync(repoA.root));
  assert.equal((scanB.value as { repos: { root: string; uncommitted: { files: number } }[] }).repos[0]?.uncommitted.files, 1);

  // 两会话各自新建 run，互不串台
  await handlePanelEndpoint('pro-tester/new', { sessionId: 's-alpha', title: 'Alpha Run', paths: ['.'] }, deps as never);
  await handlePanelEndpoint('pro-tester/new', { sessionId: 's-beta', title: 'Beta Run', paths: ['.'] }, deps as never);
  const stateA = await handlePanelEndpoint('pro-tester/state', { sessionId: 's-alpha' }, deps as never);
  const stateB = await handlePanelEndpoint('pro-tester/state', { sessionId: 's-beta' }, deps as never);
  assert.equal((stateA.value as { run: { title: string } }).run.title, 'Alpha Run');
  assert.equal((stateB.value as { run: { title: string } }).run.title, 'Beta Run');
});

test('sc_cwd：无 git 仓库目录返回空列表并携带可读诊断 note', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'e2e-nogit-'));
  const stores = new RunStores();
  const res = await handlePanelEndpoint('pro-tester/repos', { cwd: emptyDir }, {
    storeFor: (sid?: string) => stores.for(sid),
    log: () => undefined,
  } as never);
  assert.equal(res.ok, true);
  const val = res.value as { repos: unknown[]; note?: string };
  assert.deepEqual(val.repos, []);
  assert.match(val.note ?? '', /仓库|git|目录/);
});

test('sc_cwd：tester_targets 不带 cwd 时自动使用 exec.agent.session.cwd', async () => {
  const repo = makeRepo();
  repo.write('x.ts', 'export const x = 1;\n');
  repo.commit('init');
  const stores = new RunStores();
  const tools = new Map(
    goodTesterTools({
      storeFor: (sid) => stores.for(sid),
      subagents: () => undefined,
      webRecipe: testWebRecipe,
      reportFile: reportFileIo,
      log: () => undefined,
    }).map((t) => [t.name, t]),
  );
  const out = JSON.parse(String(await tools.get('tester_targets')!.execute({}, { agent: { session: { id: 's-tool', header: { cwd: repo.root } } } }))) as { repos: { root: string }[] };
  assert.equal(out.repos.length, 1);
  assert.equal(realpathSync(out.repos[0]!.root), realpathSync(repo.root));
});
