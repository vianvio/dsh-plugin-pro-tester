/**
 * 范围里**不许出现插件自己的产物**，目录条目**要展开成文件**。
 *
 * 两条都是同一次真跑里发现的：
 *
 * * 跑完一条用例之后，`.pro-tester/<发现 id>.test.mjs` 就躺在被测仓库里。下一次「未提交改动」
 *   的范围里于是多了它——探针会把插件自己的产物当成"这次改了这些文件"去读，报告跟着说"这次改动
 *   涉及 .pro-tester/…"。`.probes/` 同理。
 * * `git status --porcelain` 对"整个目录都是新文件"**只给一行**（`?? skills/`）。范围里于是出现一个
 *   目录：探针拿到的是"看这个目录"，而事实层按文件判（`isFile`），那个目录被整个跳过——这次范围
 *   一条文件都不剩，报告只说"范围内没有文件"，看着像仓库没东西可测。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expandTarget } from '../src/pro-tester/git/targets.js';
import { scanRepo } from '../src/pro-tester/git/scan.js';
import { scopesOfRun } from '../src/pro-tester/analysis/scope.js';
import { isFile } from '../src/pro-tester/analysis/fs.js';
import { ARTIFACT_DIRS, isArtifactPath } from '../src/pro-tester/domain/skip-dirs.js';
import { CASE_DIR } from '../src/pro-tester/domain/case.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { makeRepo } from './helpers/git-repo.js';

const write = (root: string, name: string, content: string): void => {
  mkdirSync(join(root, name.split('/').slice(0, -1).join('/')), { recursive: true });
  writeFileSync(join(root, name), content);
};

test('未提交改动：插件产物（.pro-tester / .probes）不进范围，目录条目展开成文件', async () => {
  const repo = makeRepo('scope-artifacts-');
  repo.write('a.txt', 'one\n');
  repo.commit('基线');
  write(repo.root, 'skills/web-info-search/search.sh', '#!/bin/sh\n');
  write(repo.root, `${CASE_DIR}/f_deadbeef.test.mjs`, 'export {};\n');
  write(repo.root, '.probes/probe-1.mts', 'export {};\n');
  repo.write('changed.txt', 'two\n');

  const scan = await scanRepo(repo.root);
  const target = await expandTarget({ repo: repo.root, kind: 'uncommitted' }, { cwd: repo.root, repos: [scan], skipped: 0 });

  assert.equal(target.files.includes(`${CASE_DIR}/f_deadbeef.test.mjs`), false, `用例产物不该进范围：${target.files.join(', ')}`);
  assert.equal(target.files.some((file) => file.startsWith('.probes/')), false, '探针产物不该进范围');
  assert.deepEqual(
    target.files.filter((file) => file.startsWith('skills/')),
    ['skills/web-info-search/search.sh'],
    '目录条目要展开成它下面的文件（porcelain 只给一行 `?? skills/`）',
  );
  assert.equal(target.files.includes('changed.txt'), true, '普通改动照旧在范围里');
  // label 里的张数是**展开后**的张数：说"3 个文件"就得真有 3 个文件。
  assert.match(target.label, new RegExp(`未提交改动（${target.files.length} 个文件）`));
});

test('事实作用域只认真实存在的文件：目录与已删掉的文件都不会被当成"该读的文件"', async () => {
  const repo = makeRepo('scope-files-');
  repo.write('a.txt', 'one\n');
  repo.commit('基线');
  repo.git('rm', '-q', 'a.txt');
  write(repo.root, 'pkg/lib.mjs', 'export {};\n');

  const run = {
    ...EMPTY_RUN('run_scope', '台账', { repo: repo.root, paths: [] }),
    scope: { repo: repo.root, paths: [], targets: [{ repo: repo.root, name: 'r', kind: 'uncommitted' as const, label: '未提交改动', commits: [], files: ['a.txt', 'pkg'] }] },
  };
  const scopes = scopesOfRun(run);
  // 全部条目都读不了（一个是目录、一个是删掉的文件）→ **如实退化成全仓**，而不是"这次范围一个文件都没有"
  // （那两者在报告里长得完全不同：前者说全仓，后者说范围内没有文件）。真正的不变量是下面这条：
  assert.ok(scopes.length >= 1, '读不出文件也要给出作用域（退化成全仓，别静默给空）');
  for (const scope of scopes) {
    for (const file of scope.files) {
      assert.equal(isFile(file), true, `事实作用域里出现了读不了的条目（目录/已删文件）：${file}`);
    }
  }
  assert.equal(scopes[0]!.files.some((file) => file.endsWith('a.txt')), false, '已经删掉的文件不进作用域');
  assert.equal(scopes[0]!.files.some((file) => file.endsWith('lib.mjs')), true, '真文件还是要读的（这里退化成全仓）');
});

test('产物清单与用例目录指的是同一个目录（两处各写一遍字面串就会漂）', () => {
  assert.equal(isArtifactPath(`${CASE_DIR}/f_1.test.mjs`), true);
  assert.equal(isArtifactPath(`./${CASE_DIR}/f_1.test.mjs`), true, '带 `./` 前缀的路径也要认');
  assert.equal(ARTIFACT_DIRS.includes(CASE_DIR as (typeof ARTIFACT_DIRS)[number]), true, `ARTIFACT_DIRS 必须含 CASE_DIR（${CASE_DIR}）`);
  assert.equal(isArtifactPath('src/pro-tester/domain/case.ts'), false, '正常代码路径不许被误伤');
  assert.equal(isArtifactPath('probes/x.ts'), false, '只有 `.probes/` 是产物，普通人写的 probes/ 不是');
});

test('未提交改动的**读数**也不含插件产物：列表说几处改动，范围里就得有几个文件', async () => {
  // 真发现 f_d873668c 的另一半：范围那一侧早就滤掉了 `.pro-tester/`，但 `parseStatus` 的
  // 张数与 sample 没滤——于是面板说"3 处改动"、范围里只有一个文件。同一份 porcelain 两条路
  // 读出来的答案必须一致（判据只有一份：`domain/skip-dirs.ts` 的 `isArtifactPath`）。
  const repo = makeRepo('scope-summary-');
  repo.write('a.txt', 'one\n');
  repo.commit('基线');
  repo.write('changed.txt', 'two\n');
  write(repo.root, `${CASE_DIR}/f_deadbeef.test.mjs`, 'export {};\n');

  const scan = await scanRepo(repo.root);
  const uncommitted = scan.uncommitted!;
  assert.equal(uncommitted.sample.some((path) => path.startsWith(CASE_DIR)), false, `产物不该进读数：${uncommitted.sample.join(', ')}`);
  assert.equal(uncommitted.files, 1, '读数里的张数 = 真被测改动（产物不算）');
  assert.equal(uncommitted.untracked, 1);
  assert.deepEqual(uncommitted.sample, ['changed.txt']);

  // 全是产物时**如实说"没有未提交改动"**（不是"有 1 处"）。
  repo.commit('把改动提交掉');
  const clean = await scanRepo(repo.root);
  assert.equal(clean.uncommitted, null, '只剩插件自己落下的东西 = 没有未提交改动');
});
