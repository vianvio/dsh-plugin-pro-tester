/**
 * 「从哪个目录找」的回归：**默认值必须是这次调用所属会话的工作区，不是宿主进程的目录**。
 *
 * 这条 bug 是真事故（不是假想）：用户把插件装进 desktop 客户端后 `tester_targets` 永远返回
 * `repos: []`——进程 cwd 是 `~/.dsh/profiles/<profile>`（app 自己的目录），三层里没有任何 `.git`。
 * 而内置 bash/read 走 `agent.session.header.cwd`，只有这个插件用 `process.cwd()`，所以"看起来一切正常"
 * 但什么都没找到。这一组测试钉的就是那一段：**换一个进程 cwd，会话工作区照样得被找到**。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo } from './helpers/git-repo.js';
import { scratchPath } from './helpers/scratch.js';
import { testWebRecipe } from './helpers/web-recipe.js';
import { reportFileIo } from './helpers/report-io.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../src/pro-tester/tools/index.js';
import { cwdOf } from '../src/pro-tester/tools/shared.js';

/** 一个空目录（不在任何 git 仓库里）：模拟"宿主进程的 cwd"。 */
function emptyDir(): string {
  return mkdtempSync(join(tmpdir(), 'pt-cwd-empty-'));
}

/** 工具运行上下文：`header.cwd` 就是会话工作区——与宿主真实传进来的形状一致。 */
function execWith(sessionCwd?: string) {
  return { agent: { session: { id: 'session-cwd', header: sessionCwd === undefined ? {} : { cwd: sessionCwd } } }, signal: new AbortController().signal } as never;
}

function harness() {
  const store = new RunStore(scratchPath(`cwd-${Math.random().toString(36).slice(2)}.json`));
  const tools = new Map(
    goodTesterTools({ storeFor: () => store, subagents: () => undefined, webRecipe: testWebRecipe, reportFile: reportFileIo, log: () => {} }).map((tool) => [tool.name, tool]),
  );
  const call = async (name: string, args: unknown, exec: unknown): Promise<Record<string, unknown>> =>
    JSON.parse(String(await tools.get(name)!.execute(args, exec as never))) as Record<string, unknown>;
  return { store, call };
}

test('cwdOf 的优先级：显式参数 → 会话工作区 → 进程目录（每次都说清来源）', () => {
  const exec = execWith('/w/session');
  assert.deepEqual(cwdOf(exec, '/w/explicit'), { cwd: '/w/explicit', source: 'args' });
  assert.deepEqual(cwdOf(exec), { cwd: '/w/session', source: 'session' });
  // 空白参数不算"显式传了"——回落而不是拿着空串去找目录。
  assert.deepEqual(cwdOf(exec, '   '), { cwd: '/w/session', source: 'session' });
  // 会话头里没有 cwd（老会话 / 无 agent 的 SDK 调用）：兜底是进程目录，但**如实说**这是兜底。
  assert.deepEqual(cwdOf(execWith()), { cwd: process.cwd(), source: 'process' });
  assert.deepEqual(cwdOf(undefined), { cwd: process.cwd(), source: 'process' });
  // 会话头里的 cwd 只认非空字符串：类型不对就回落，别把对象当路径用。
  assert.equal(cwdOf({ agent: { session: { header: { cwd: 42 } } } } as never).source, 'process');
});

test('tester_targets：进程目录里没有仓库，会话工作区里的仓库照样找得到（真事故的形状）', async () => {
  const repo = makeRepo('pt-cwd-fixture-');
  repo.write('a.txt', 'a\n');
  repo.commit('第一个提交');
  const { call } = harness();
  const result = await call('tester_targets', {}, execWith(repo.root));
  assert.equal(result.cwdSource, 'session');
  assert.equal(result.cwd, repo.root);
  // git 报的是 realpath（macOS 上 `/tmp` → `/private/var/...`），比较时按同一把尺子。
  assert.deepEqual((result.repos as { root: string }[]).map((item) => realpathSync(item.root)), [realpathSync(repo.root)]);
  // 找到了就别塞诊断：note 只在"空手而归"时出现。
  assert.equal(result.note, undefined);
});

test('tester_targets：显式 cwd 压过会话工作区（想找别处时它说了算）', async () => {
  const repo = makeRepo('pt-cwd-explicit-');
  repo.write('a.txt', 'a\n');
  repo.commit('第一个提交');
  const { call } = harness();
  const result = await call('tester_targets', { cwd: repo.root }, execWith(emptyDir()));
  assert.equal(result.cwdSource, 'args');
  assert.deepEqual((result.repos as { root: string }[]).map((item) => realpathSync(item.root)), [realpathSync(repo.root)]);
});

test('tester_targets：扫不到仓库时给的是诊断，不是一个看起来正常的空数组', async () => {
  const { call } = harness();
  const empty = emptyDir();
  const result = await call('tester_targets', {}, execWith(empty));
  assert.deepEqual(result.repos, []);
  const note = String(result.note);
  // 三个必须说清的事实：看的是哪个目录、它为什么空、下一步怎么办。
  assert.ok(note.includes(empty), `诊断要点名看的是哪个目录：${note}`);
  assert.ok(note.includes('不在任何 git 仓库里'), `要说清为什么空：${note}`);
  assert.ok(note.includes('显式传 cwd'), `要给下一步：${note}`);
});

test('tester_targets：落到宿主自己的目录时要明说（profile / node_modules）', async () => {
  const { call } = harness();
  const profile = join(mkdtempSync(join(tmpdir(), 'pt-host-')), '.dsh', 'profiles', 'desktop');
  mkdirSync(profile, { recursive: true });
  const result = await call('tester_targets', {}, execWith(profile));
  assert.deepEqual(result.repos, []);
  assert.ok(String(result.note).includes('宿主自己的'), `要认出"这是 app 的目录而不是工作区"：${result.note}`);
});

test('tester_run：范围的根按会话工作区算（不是进程目录），并如实报出来源', async () => {
  const repo = makeRepo('pt-cwd-run-');
  const { store, call } = harness();
  const created = await call('tester_run', { description: '按描述测一次' }, execWith(repo.root));
  assert.equal(created.cwdSource, 'session');
  assert.equal(created.cwd, repo.root);
  assert.equal(store.current()!.scope.repo, repo.root, '范围根取错 = 事实与探针都在别处跑');
});
