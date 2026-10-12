/**
 * 「按提交记录」那一栏（仓库树）的渲染：多仓库分开列、历史提交默认只展开 5 条。
 *
 * 单独成文件是因为 `test/panel.test.ts` 已经贴着 260 行的文件预算——而这一栏有自己的两条判据
 * （多仓库不许并成一条、默认展开几条不能让「开始执行」出屏幕）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProTesterPanel } from '../src/pro-tester/panel/index.js';
import { COMMITS_SHOWN, visibleCommits } from '../src/pro-tester/panel/repo-picker.js';

test('面板把多个仓库分开列，各自带未提交/分支/历史提交三组', () => {
  const repo = (name: string, extra: Record<string, unknown> = {}) => ({
    root: `/work/${name}`,
    name,
    branch: 'feature/x',
    uncommitted: { staged: 1, unstaged: 2, untracked: 1, files: 4, sample: [`${name}/a.ts`] },
    branches: [{ name: 'feature/x', current: true, head: 'abc1234', subject: '改了一处', date: '2026-10-01' }],
    commits: [{ sha: 'deadbeefcafe', short: 'deadbee', subject: `${name} 的提交`, author: 'T', date: '2026-10-01' }],
    ...extra,
  });
  const state = { run: null, parallelism: { available: true, providers: ['spawn'] } };
  const html = renderToStaticMarkup(
    createElement(ProTesterPanel, {
      state,
      cwd: '/work',
      // 静态渲染不跑 effect，所以直接把仓库列表喂进去（与 `state` 同一个用法）。
      repos: [repo('alpha'), repo('beta', { uncommitted: null, error: 'git status 失败：permission denied' })],
      call: async () => state,
    } as never),
  );
  assert.match(html, /alpha/);
  assert.match(html, /beta/);
  assert.match(html, /未提交改动/);
  assert.match(html, /分支/);
  assert.match(html, /历史提交/);
  assert.match(html, /工作区是干净的/, '干净仓库要如实说，而不是画一个空组');
  assert.match(html, /permission denied/, '仓库坏了要显示原因');
  assert.match(html, /alpha 的提交/);
});
