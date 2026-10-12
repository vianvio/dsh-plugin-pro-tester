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
import { expandTarget, expandTargets, expandSelectionInput, parseSelections } from '../src/pro-tester/git/targets.js';
import { gitConcurrency, resetGitConcurrencyPeak } from '../src/pro-tester/git/exec.js';
import { describeTargets } from '../src/pro-tester/domain/scope.js';
import { makeRepo } from './helpers/git-repo.js';

test('parseStatus：前两列是状态码，路径不能被 trim 坏（a.txt 不能变成 .txt）', () => {
  const parsed = parseStatus(' M a.txt\n?? untracked.txt\nM  staged.txt\n');
  assert.deepEqual(parsed?.sample, ['a.txt', 'untracked.txt', 'staged.txt']);
  assert.equal(parsed?.unstaged, 1);
  assert.equal(parsed?.untracked, 1);
  assert.equal(parsed?.staged, 1);
  assert.equal(parsed?.files, 3);
  assert.equal(parseStatus(''), null);

  // 路径自己含 ` -> `：git 会把它整条引号起来。**引号里的箭头不是改名分隔符**，
  // 只有改名/复制行（状态码里有 R/C）才在**引号外**取箭头右边。
  const arrows = parseStatus('?? "a -> b.ts"\nR  "old -> one.txt" -> "new -> two.txt"\n');
  assert.deepEqual(arrows?.sample, ['a -> b.ts', 'new -> two.txt'], '普通行的箭头不是分隔符；改名行取引号外那段');
});

test('文件名里带 " -> " 不算改名：未跟踪的箭头文件与改名后的箭头名字都要进范围', async () => {
  // 真事故：`statusPath` 从前无条件 `lastIndexOf(' -> ')`，`?? "a -> b.ts"` 被切成 `b.ts"`，
  // 下游 existsSync 一过滤就没了——范围声明 2 个文件、磁盘上只找到 1 个。
  const repo = makeRepo();
  repo.write('base.txt', 'x\n');
  repo.commit('初始');
  repo.write('a -> b.ts', 'y\n');
  repo.git('mv', 'base.txt', 'new -> name.txt');

  const scan = await scanRepos({ cwd: repo.root });
  const uncommitted = scan.repos[0]!.uncommitted!;
  assert.ok(uncommitted.sample.includes('a -> b.ts'), `未跟踪的箭头文件名被解析坏了：${uncommitted.sample.join('、')}`);
  assert.ok(uncommitted.sample.includes('new -> name.txt'), `改名的箭头名字被解析坏了：${uncommitted.sample.join('、')}`);

  const target = await expandTarget({ repo: repo.root, kind: 'uncommitted' }, scan);
  assert.deepEqual([...target.files].sort(), ['a -> b.ts', 'new -> name.txt'], '展开出来的范围必须两个都在');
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

test('改名与非 ASCII 路径都要算数：范围里不许静默少文件', async () => {
  const repo = makeRepo();
  repo.write('old.txt', 'x\n');
  repo.write('中文名.txt', 'y\n');
  repo.commit('初始');
  // 改名（git status 会输出 `R  old.txt -> new.txt`）与改一个非 ASCII 路径的文件。
  repo.git('mv', 'old.txt', 'new.txt');
  repo.write('中文名.txt', 'y2\n');

  const scan = await scanRepos({ cwd: repo.root });
  const uncommitted = scan.repos[0]!.uncommitted!;
  assert.ok(uncommitted.sample.includes('new.txt'), `改名要取箭头右边那个真路径，实际：${uncommitted.sample.join('、')}`);
  assert.ok(!uncommitted.sample.some((path) => path.includes('->')), '不许把 `old -> new` 整串当路径');
  assert.ok(uncommitted.sample.includes('中文名.txt'), '非 ASCII 路径不能被引号串糊掉');

  const target = await expandTarget({ repo: repo.root, kind: 'uncommitted' }, scan);
  assert.deepEqual([...target.files].sort(), ['new.txt', '中文名.txt'], '展开出来的文件清单必须包含这两处真改动');
  assert.equal(target.error, undefined);
});

test('分支找不到基线时：如实说"找不到基线"，不许拿展示窗口里最老的提交去凑范围', async () => {
  const repo = makeRepo();
  repo.write('a.txt', '1\n');
  repo.commit('一');
  repo.git('checkout', '-q', '-b', 'feature/x');
  repo.write('b.txt', '2\n');
  repo.commit('二');
  // 把基线分支删掉：main 不在了，`baseBranchOf` 返回 null。
  repo.git('branch', '-D', 'main');

  const scan = await scanRepos({ cwd: repo.root });
  const target = await expandTarget({ repo: repo.root, kind: 'branch', ref: 'feature/x' }, scan);
  assert.match(target.label, /找不到基线分支/, `label 要说清降级的原因：${target.label}`);
  assert.doesNotMatch(target.label, /退化成最近 1 次提交/, '不许用"退化成最近 1 次提交"这种断言式措辞盖住空结果');
  assert.deepEqual(target.files, ['b.txt'], '退化成"最近 1 次提交"，而不是把整个窗口都算进来');
});

test('单提交仓库上 sha~1..ref 真的会失败：显式退化成"第一个提交"，不许编一句"最近 1 次提交"（真发现 f_d1943e18）', async () => {
  // 只有一个提交的仓库：`git log <sha>~1..<ref>` 是 unknown revision（没有父提交）。
  const repo = makeRepo();
  repo.write('a.txt', 'x\n');
  repo.commit('only commit');
  repo.git('checkout', '-q', '-b', 'work');
  repo.git('branch', '-D', 'main'); // 找不到基线 → 走"最近一次提交"那条路（发现原文的复现场景）

  const scan = await scanRepos({ cwd: repo.root });
  const target = await expandTarget({ repo: repo.root, kind: 'branch', ref: 'work' }, scan);

  // 从前：commits=[]、error=undefined、label 却写"退化成最近 1 次提交"——失败看起来像正常结果。
  assert.doesNotMatch(target.label, /退化成最近 1 次提交/, '失败不能被措辞盖住');
  assert.match(target.label, /第一个提交/, `label 要说明为什么退化：${target.label}`);
  assert.deepEqual(target.files, ['a.txt'], '退化成的那条提交的清单照样要列出来（show --root）');
  assert.equal(target.commits.length, 1, '显式退化成"就这一条提交"');
  assert.equal(target.commits[0]!.sha, repo.git('rev-parse', 'HEAD').trim());
  assert.equal(target.commits[0]!.subject, 'only commit');
});

test('独立 git 命令并发跑：并发度 >1 且不超过上限（真发现 f_df50268f）', async () => {
  // 断言的是**确定性**的读数：全局并发峰值。为什么不断言墙钟耗时——审计期间实测过：在同时跑着
  // 十几个测试文件的机器上，4 条 git 子进程互相抢 CPU，并发跑未必比串行快（实测 118ms vs 141ms），
  // 拿它当判据就是一个会抖的竞速。峰值 + 上限把"它真的在并发池里跑、且不许无界"钉死。
  const dir = mkdtempSync(join(tmpdir(), 'gt-parallel-'));
  for (let index = 0; index < 4; index += 1) {
    const repo = makeRepo(`gt-p-${index}-`);
    repo.write('a.txt', `${index}\n`);
    repo.commit(`提交 ${index}`);
    execFileSync('mv', [repo.root, join(dir, `repo-${index}`)]);
  }

  resetGitConcurrencyPeak();
  const scan = await scanRepos({ cwd: dir });
  assert.equal(scan.repos.length, 4);
  assert.ok(scan.repos.every((repo) => repo.error === undefined), '并发不该把某个仓库的错误吞掉');
  const { peak } = gitConcurrency();
  assert.ok(peak > 1, `并发池真的在并发（峰值 ${peak}）`);
  assert.ok(peak <= 4, `并发要有全局上限（峰值 ${peak}）`);
});

test('「哪些勾选合法 / 怎么展开」只有一份：空 repo 不静默丢，两条入口得到同一种结果（真发现 f_bebc7cc4）', async () => {
  const repo = makeRepo();
  repo.write('x.txt', 'x\n');
  repo.commit('只有一次提交');

  // 解析：合法的进 selections，不合法的留下原因（不是被 filter 掉）。
  const parsed = parseSelections([
    { repo: repo.root, kind: 'commit', ref: 'HEAD' },
    { repo: '', kind: 'commit', ref: 'HEAD' },
    { repo: repo.root, kind: '不存在的 kind' },
  ]);
  assert.equal(parsed.selections.length, 1);
  assert.deepEqual(parsed.items.map((item) => ('problem' in item ? 'problem' : 'ok')), ['ok', 'problem', 'problem']);

  // 展开：同一份 payload（含空 repo）不静默消失——那一条会展开成带 error 的 target。
  const expanded = await expandSelectionInput([{ repo: '', kind: 'commit', ref: 'HEAD' }, { repo: repo.root, kind: 'commit', ref: 'HEAD' }], repo.root);
  assert.equal(expanded.length, 2, '不合法的选择也要留下来（带 error），不是被丢掉');
  assert.match(expanded[0]!.error ?? '', /repo 为空/, '空 repo 必须留下可读的错误');
  assert.equal(expanded[0]!.files.length, 0);
  assert.deepEqual(expanded[1]!.files, ['x.txt'], '合法的选择照常展开');

  // 面板端（`panel-rpc/panel-deps.ts` 的 expandSelections）与工具端调的是同一个函数——这里直接钉函数本身。
  assert.equal(typeof expandSelectionInput, 'function');
});
