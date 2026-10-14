/**
 * 面板开测试时的**范围解析**：选了提交记录走 git（并展开到具体文件），否则走描述。
 *
 * 从 `panel-rpc.test.ts` 拆出来的（那边贴着 260 行预算，而这一组是"范围怎么定"的独立主题）：
 * 范围定错是最贵的一种错——探针会跑错工作区、报告指错仓库，而界面上看起来一切正常。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { panelDeps as deps } from './helpers/panel-deps.js';
import { makeRepo } from './helpers/git-repo.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';

test('两种入口：选了提交记录走 git，否则走描述（描述为空 = 模型自行判断）', async () => {
  const repo = makeRepo();
  repo.write('x.txt', 'x\n');
  repo.commit('只有一次提交');
  const d = deps('entries');

  const gitRun = await handlePanelEndpoint('pro-tester/new', { cwd: repo.root, targets: [{ repo: repo.root, kind: 'commit', ref: 'HEAD' }] }, d);
  const created = (gitRun.value as { run: { scope: { mode: string; targets: { files: string[] }[] }; title: string } }).run;
  assert.equal(created.scope.mode, 'git');
  assert.deepEqual(created.scope.targets[0]!.files, ['x.txt'], '范围要展开到具体文件');
  assert.match(created.title, /提交记录/);

  await handlePanelEndpoint('pro-tester/clear', {}, d);
  const describeRun = await handlePanelEndpoint('pro-tester/new', { description: '换座席时的上下文交接' }, d);
  const described = (describeRun.value as { run: { scope: { mode: string; targets: unknown[] }; title: string } }).run;
  assert.equal(described.scope.mode, 'describe');
  assert.equal(described.scope.targets.length, 0);
  assert.equal(described.title, '换座席时的上下文交接');

  await handlePanelEndpoint('pro-tester/clear', {}, d);
  const emptyRun = await handlePanelEndpoint('pro-tester/new', { description: '' }, d);
  const judged = (emptyRun.value as { run: { scope: { mode: string; claim?: string }; events: unknown[] } }).run;
  assert.equal(judged.scope.mode, 'describe');
  assert.equal(judged.scope.claim, undefined, '没描述就没有"要验证的声称"');
  assert.match(JSON.stringify(judged.events), /模型自行判断/);

  // 仓库扫描端点：面板那一栏的数据来源。
  const scanReply = await handlePanelEndpoint('pro-tester/repos', { cwd: repo.root }, d);
  assert.equal((scanReply.value as { repos: unknown[] }).repos.length, 1);
});
