// @purpose 校验会话间的工作区隔离、空仓库诊断，以及 DSH 0.3 注册失败后备用路由的目录读取、回退与卸载
// @scenario sc_mxvbpugh_3
// @scenario sc_cwd
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/session-cwd-repos.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../../../test/helpers/scratch.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { RunStores } from '../../../src/pro-tester/persistence/stores.js';
import { makeRepo } from '../../../test/helpers/git-repo.js';
import { fakeHost, invoker } from '../../../test/helpers/built-host.js';
import { install } from '../../../src/pro-tester/host/install.js';
import { diag } from '../../../src/pro-tester/host/diagnostics.js';
import { apply } from '../../../src/client.js';

test('sc_cwd / sc_mxvbpugh_3：DSH 0.3 注册失败后，工具与面板按会话切换及回退工作树，卸载释放备用路由', async (t) => {
  const repoA = makeRepo();
  t.after(() => rmSync(repoA.root, { recursive: true, force: true }));
  repoA.write('a.txt', 'alpha\n');
  repoA.commit('init a');
  const feature = mkdtempSync(join(tmpdir(), 'pt-worktree-'));
  t.after(() => rmSync(feature, { recursive: true, force: true }));
  repoA.git('worktree', 'add', '-q', '-b', 'feature', feature);
  const alpha = { id: 's-alpha', header: { cwd: repoA.root } };
  const beta = { id: 's-beta', header: {} };
  const sessions = new Map([[alpha.id, alpha], [beta.id, beta]]);
  let active = repoA.root;
  let failed = false;
  const wd = { defaultDirectory: '/deployment', get(session: unknown) {
    if (failed) throw new Error('lookup failed token=private-value');
    return session === alpha ? active : feature;
  } };
  const host = fakeHost({ agents: { get: (id: string) => ({ session: sessions.get(id) }) } });
  t.after(host.dispose);
  const registerRoute = t.mock.method(host.ctx.webServer!, 'register');
  let registrations = 0;
  diag.clear();
  install({
    ...host.ctx,
    connection: {
      admit: () => ({ peer: {} }),
      rpc: { handle() { registrations++; throw new Error('native unavailable'); } },
    },
    get: (key: string) => key === 'workingDirectory' ? wd : host.ctx.get(key),
  } as never);
  assert.equal(registrations, 1);
  const warnings = diag.list().filter(e => e.level === 'warn' && e.data?.stage === 'register');
  assert.deepEqual(warnings.map(e => e.data?.method), ['rpc']);
  assert.equal(registerRoute.mock.callCount(), 1);
  assert.deepEqual(host.routes, ['/pro-tester']);
  const invoke = invoker(host.registered[0]!);
  const tool = async (name: string, args = {}, session: typeof alpha | typeof beta = alpha) => JSON.parse(String(
    await host.toolList.find((item) => item.name === name)!.execute(args, { agent: { session } }),
  ));
  let view: any;
  apply({
    slots: { inject: (_: string, fn: () => void) => fn(), register: (spec: any) => { if (spec.name === 'conversation.view') view = spec; } },
    sessions: { list: { getSnapshot: () => ({ current: beta.id, byId: { [alpha.id]: { cwd: repoA.root }, [beta.id]: { cwd: feature } } }) } },
    connection: { rpc: { call: async (_: string, method: string, body: unknown) => (await invoke(method, body)).result } },
  });
  const bound = view.inject(alpha.id);
  const scan = (cwd?: string) => bound.call('pro-tester/repos', { sessionId: beta.id, cwd });
  const main = await scan();
  assert.equal(realpathSync(main.repos[0].root), realpathSync(repoA.root));
  assert.equal((await tool('tester_targets')).repos[0].root, main.repos[0].root);
  const other = (await invoke('pro-tester/repos', { sessionId: beta.id })).result.value;
  assert.equal(other.repos[0].branch, 'feature', '无初始 cwd 时也认迁移');
  active = feature;
  for (const result of [await scan(), await tool('tester_targets')]) {
    assert.equal(result.cwdSource, 'session');
    assert.equal(result.repos[0].branch, 'feature');
    assert.equal(realpathSync(result.repos[0].root), realpathSync(feature));
  }
  assert.equal((await scan(repoA.root)).repos[0].branch, 'main');
  assert.equal((await tool('tester_targets', { cwd: repoA.root })).cwdSource, 'args');
  const created = await tool('tester_run', { title: 'Alpha Run', description: '工作区迁移' });
  assert.equal(realpathSync(created.cwd), realpathSync(feature));
  await tool('tester_run', { title: 'Beta Run', description: '另一会话' }, beta);
  const assertHeaderFallback = async () => {
    const result = await scan();
    // 客户端快照与会话头指向同一目录，仅核对路径会漏掉宿主未回退的情况。
    assert.equal(result.cwdSource, 'session');
    assert.equal(realpathSync(result.repos[0].root), realpathSync(alpha.header.cwd));
  };
  active = '';
  await assertHeaderFallback();
  active = '   ';
  await assertHeaderFallback();
  failed = true;
  await assertHeaderFallback();
  const warning = diag.list().find((e) => e.level === 'warn' && e.data?.stage === 'workingDirectory.get');
  assert.equal(warning?.data?.sessionId, alpha.id);
  assert.equal(warning?.data?.fallbackSource, 'header.cwd');
  assert.doesNotMatch(JSON.stringify(warning), /private-value/);
  const previous = (await bound.call('pro-tester/state')).run;
  assert.equal(previous.title, 'Alpha Run');
  assert.equal(realpathSync(previous.scope.repo), realpathSync(feature), '已建范围不随目录变化');
  assert.equal((await invoke('pro-tester/state', { sessionId: beta.id })).result.value.run.title, 'Beta Run');
  host.dispose();
  assert.equal(host.registered.length, 0);
  const stale = (await invoke('pro-tester/state', { sessionId: alpha.id })).result;
  assert.equal(stale.ok, false);
  assert.ok(stale.error && 'code' in stale.error);
  assert.equal(stale.error.code, 'gateway/unavailable');
});

test('sc_cwd：无 git 仓库目录返回空列表并携带可读诊断 note', async (t) => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'e2e-nogit-'));
  t.after(() => rmSync(emptyDir, { recursive: true, force: true }));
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
