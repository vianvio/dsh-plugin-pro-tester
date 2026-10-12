/**
 * 「会话工作区」这条链路的回归（DSH 0.2.0 真事故，2026-10-12 用户报）。
 *
 * 两层各有一次"看起来很正常的错"，它们叠在一起才成了用户看到的那一幕：
 *
 * 1. **客户端**：0.2.0 把会话列表快照上的 `current` 删了（只剩 `ids / byId / phase / …`），
 *    而插件只认 `current` → 当前会话读成 `undefined` → 面板拿不到工作区。
 * 2. **宿主**：面板端点只认 `body.cwd`，拿不到就 `process.cwd()`——而宿主进程的 cwd 是
 *    `~/.dsh/profiles/<profile>`（app 自己的目录，一个 git 仓库都没有）。
 *
 * 症状：仓库列表空了（"读不到 git"）+「按描述」建出来的 run 把范围根记成那个目录（"路径不对"）。
 * 这一组把两层的判据都钉住：**读不到就如实说读不到，别安静地换一个目录**。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo } from './helpers/git-repo.js';
import { panelDeps } from './helpers/panel-deps.js';
import { currentSessionId, sessionCwdOf, type SessionListLike } from '../src/pro-tester/panel/current-session.js';
import { cwdForPanel } from '../src/pro-tester/panel-rpc/panel-deps.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';

/** 0.1.x 的快照：`current` 直接给了 id。 */
const oldShape: SessionListLike = { current: 'session-a', byId: { 'session-a': { id: 'session-a', cwd: '/w/old' } } };
/** 0.2.0 的快照：没有 `current`，屏幕上的那个由 `retainedBy.mainView > 0` 表示。 */
const newShape: SessionListLike = {
  byId: {
    'session-x': { id: 'session-x', cwd: '/w/other', retainedBy: { sidebar: 1 } },
    'session-y': { id: 'session-y', cwd: '/w/on-screen', retainedBy: { mainView: 1 } },
  },
};

test('当前会话 id：两代 DSH 的形状都要认（0.2.0 删掉了 current）', () => {
  assert.equal(currentSessionId(oldShape), 'session-a', '0.1.x：current 说了算');
  assert.equal(currentSessionId(newShape), 'session-y', '0.2.0：主视图持有的那一行才是屏幕上的会话');
  // 读不到就如实 undefined：**不猜第一个**（猜错会把探针派到别的会话的工作区去跑）。
  assert.equal(currentSessionId({ byId: { 'session-z': { id: 'session-z' } } }), undefined);
  assert.equal(currentSessionId({ current: '   ' }), undefined, '空白 current 不算"读到了"');
  assert.equal(currentSessionId(undefined), undefined);
  // 主视图计数为 0（只是被别处引用着）不算当前。
  assert.equal(currentSessionId({ byId: { a: { id: 'a', cwd: '/w', retainedBy: { mainView: 0 } } } }), undefined);
});

test('会话工作区：只认非空字符串（别的类型一律当作读不到）', () => {
  assert.equal(sessionCwdOf(oldShape, 'session-a'), '/w/old');
  assert.equal(sessionCwdOf(newShape, 'session-y'), '/w/on-screen');
  assert.equal(sessionCwdOf(newShape, 'session-nope'), undefined);
  assert.equal(sessionCwdOf({ byId: { a: { id: 'a', cwd: 42 } } }, 'a'), undefined);
  assert.equal(sessionCwdOf(newShape, undefined), undefined);
});

test('面板的 cwd 判据：body → 按会话 id 反查 → 进程目录（来源如实报出）', () => {
  const deps = { sessionCwd: (id?: string) => (id === 'session-a' ? '/w/session' : undefined) };
  assert.deepEqual(cwdForPanel(deps, { cwd: '/w/body' }), { cwd: '/w/body', source: 'body' });
  // 这一条就是真事故的形状：客户端没带 cwd（新版读不到 current），靠会话 id 反查救回来。
  assert.deepEqual(cwdForPanel(deps, { sessionId: 'session-a' }), { cwd: '/w/session', source: 'session' });
  assert.deepEqual(cwdForPanel(deps, { sessionId: 'session-b' }), { cwd: process.cwd(), source: 'process' });
  assert.deepEqual(cwdForPanel({}, {}), { cwd: process.cwd(), source: 'process' });
});

test('面板列仓库：客户端没带 cwd 时，按会话 id 反查会话工作区（不是宿主进程目录）', async () => {
  const repo = makeRepo('pt-panel-cwd-');
  repo.write('a.txt', 'a\n');
  repo.commit('第一个提交');
  const d = panelDeps('cwd-repos');
  // 只给 sessionId（0.2.0 上面板真实发的就是这份 payload），宿主按会话把工作区找回来。
  const scan = await handlePanelEndpoint('pro-tester/repos', { sessionId: 'session-1' }, { ...d, sessionCwd: () => repo.root });
  const value = scan.value as { cwd: string; cwdSource: string; repos: { root: string }[]; note?: string };
  assert.equal(value.cwdSource, 'session');
  assert.deepEqual(value.repos.map((item) => realpathSync(item.root)), [realpathSync(repo.root)]);
  assert.equal(value.note, undefined, '找到了就别塞诊断');
});

test('面板列仓库：连会话都读不到时，空结果必须带诊断（说清看的是哪个目录）', async () => {
  const d = panelDeps('cwd-empty');
  // 把进程挪到一个空目录：真事故里那个"宿主进程目录"就是 `~/.dsh/profiles/<profile>`
  // ——里面没有 git 仓库，所以只认 `process.cwd()` 的实现会安静地回一个空列表。
  const before = process.cwd();
  const empty = mkdtempSync(join(tmpdir(), 'pt-host-cwd-'));
  process.chdir(empty);
  try {
    const scan = await handlePanelEndpoint('pro-tester/repos', { sessionId: 'session-1' }, d);
    const value = scan.value as { cwd: string; cwdSource: string; repos: unknown[]; note?: string };
    assert.equal(value.cwdSource, 'process', '两道保险都没有时，如实标记这是进程目录兜底');
    assert.equal(value.cwd, realpathSync(empty), 'macOS 上 /var → /private/var，按同一把尺子比');
    assert.deepEqual(value.repos, []);
    assert.ok(String(value.note).includes(empty), `诊断要点名看的是哪个目录：${value.note}`);
  } finally {
    process.chdir(before);
  }
});

test('按描述新建：范围根按会话工作区算，并如实报出来源（不是进程目录）', async () => {
  const repo = makeRepo('pt-panel-cwd-run-');
  const d = panelDeps('cwd-new');
  const created = await handlePanelEndpoint(
    'pro-tester/new',
    { sessionId: 'session-1', description: '按描述测一次' },
    { ...d, sessionCwd: () => repo.root, resolveParent: () => undefined },
  );
  const value = created.value as { cwdSource: string; run: { scope: { repo?: string; mode?: string } } };
  assert.equal(value.cwdSource, 'session');
  assert.equal(value.run.scope.repo, repo.root, '范围根取错 = 事实与探针都在别处跑');
  assert.equal(value.run.scope.mode, 'describe');
});

test('显式 cwd 仍然压过一切（想找别处时它说了算）', async () => {
  const repo = makeRepo('pt-panel-cwd-explicit-');
  const d = panelDeps('cwd-explicit');
  const created = await handlePanelEndpoint(
    'pro-tester/new',
    { sessionId: 'session-1', cwd: repo.root, description: '显式指定' },
    { ...d, sessionCwd: () => '/w/elsewhere', resolveParent: () => undefined },
  );
  const value = created.value as { cwdSource: string; run: { scope: { repo?: string } } };
  assert.equal(value.cwdSource, 'body');
  assert.equal(value.run.scope.repo, repo.root);
});
