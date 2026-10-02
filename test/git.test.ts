/**
 * git 层单测：解析、扫描、三种目标展开。
 *
 * 全部跑**真 git 仓库**（临时目录里 init/commit/branch/改文件）。这一层被咬过的两个坑
 * （`git status --porcelain` 不能 trim、`git branch --format` 不展开 `%x09`）只有真 git 才现形。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseStatus } from '../src/pro-tester/git/parse.js';
import { repoRootOf, scanRepo, scanRepos } from '../src/pro-tester/git/scan.js';
import { expandTarget, expandTargets } from '../src/pro-tester/git/targets.js';
import { describeTargets } from '../src/pro-tester/domain/run.js';
import { makeRepo } from './helpers/git-repo.js';

test('parseStatus：前两列是状态码，路径不能被 trim 坏（a.txt 不能变成 .txt）', () => {
  const parsed = parseStatus(' M a.txt\n?? untracked.txt\nM  staged.txt\n');
  assert.deepEqual(parsed?.sample, ['a.txt', 'untracked.txt', 'staged.txt']);
  assert.equal(parsed?.unstaged, 1);
  assert.equal(parsed?.untracked, 1);
  assert.equal(parsed?.staged, 1);
  assert.equal(parsed?.files, 3);
  assert.equal(parseStatus(''), null);
});

test('扫仓库：未提交改动、分支、历史提交都列得出来', async () => {
  const repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commit('第一次提交');
  // 一条分支，领先一次提交
  repo.git('checkout', '-q', '-b', 'feature/x');
  repo.write('b.txt', 'two\n');
  repo.commit('分支上的提交');
  // 未提交：改一处 + 加一个未跟踪文件
  repo.write('a.txt', 'one-changed\n');
  repo.write('untracked.txt', 'new\n');

  const scan = await scanRepo(repo.root);
  assert.equal(scan.error, undefined);
  assert.equal(scan.branch, 'feature/x');
  assert.equal(scan.uncommitted?.files, 2, '一处改动 + 一个未跟踪文件');
  assert.equal(scan.uncommitted?.untracked, 1);
  assert.equal(scan.uncommitted?.unstaged, 1);
  assert.equal(scan.branches.length, 2);
  assert.equal(scan.branches.find((branch) => branch.name === 'feature/x')?.current, true);
  assert.deepEqual(scan.commits.map((commit) => commit.subject), ['分支上的提交', '第一次提交']);
  // 分支列表要真的分行（`git branch --format` 不展开 `%x09`，必须用真制表符）。
  assert.ok(scan.branches.every((branch) => branch.name && !branch.name.includes('\t')));
});

test('空仓库与不是仓库的目录：不炸，如实说', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'gt-empty-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: empty, stdio: 'pipe' });
  const scanned = await scanRepo(empty);
  assert.deepEqual(scanned.commits, [], '还没有提交不是错误');
  assert.equal(scanned.error, undefined, '空仓库不该被当成失败');

  const plain = mkdtempSync(join(tmpdir(), 'gt-plain-'));
  assert.equal(await repoRootOf(plain), null, '不是仓库 → null');
  const result = await scanRepos({ cwd: plain });
  assert.deepEqual(result.repos, []);
  assert.equal(result.skipped, 0);
});

test('三种选择的展开：未提交改动 / 某次提交 / 分支相对基线', async () => {
  const repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commit('第一次提交');
  repo.git('checkout', '-q', '-b', 'feature/x');
  repo.write('b.txt', 'two\n');
  repo.commit('分支上的提交');
  repo.write('a.txt', 'one-changed\n');
  repo.write('untracked.txt', 'new\n');

  const scan = await scanRepo(repo.root);
  const scanResult = { cwd: repo.root, repos: [scan], skipped: 0 };

  const uncommitted = await expandTarget({ repo: repo.root, kind: 'uncommitted' }, scanResult);
  assert.equal(uncommitted.error, undefined);
  assert.match(uncommitted.label, /未提交改动（2 个文件）/);
  assert.deepEqual(uncommitted.files.sort(), ['a.txt', 'untracked.txt']);

  const commit = await expandTarget({ repo: repo.root, kind: 'commit', ref: scan.commits[0]!.sha }, scanResult);
  assert.equal(commit.commits.length, 1);
  assert.deepEqual(commit.files, ['b.txt'], '第 N 次提交带的是它自己改的文件');
  assert.match(commit.label, /分支上的提交/);

  const branch = await expandTargets([{ repo: repo.root, kind: 'branch', ref: 'feature/x' }], scanResult);
  assert.equal(branch[0]?.base, 'main');
  assert.equal(branch[0]?.commits.length, 1, '相对 main 只有一条提交');
  assert.deepEqual(branch[0]?.files, ['b.txt']);

  const described = describeTargets(branch);
  assert.match(described, /仓库/);
  assert.match(described, /基线：main/);
  assert.match(described, /b\.txt/);
});

test('展开失败要如实说：不存在的分支留 error，描述里写明"展开失败"', async () => {
  const repo = makeRepo();
  repo.write('a.txt', 'one\n');
  repo.commit('只有一次提交');
  const scan = await scanRepo(repo.root);
  const missing = await expandTarget({ repo: repo.root, kind: 'branch', ref: 'nope' }, { cwd: repo.root, repos: [scan], skipped: 0 });
  assert.ok(missing.error, '不存在的分支必须留一条 error，而不是编一个空范围');
  assert.match(describeTargets([missing]), /展开失败/);
});
