/**
 * 面板渲染测试（静态标记）。
 *
 * 面板是唯一没法在无头环境里点一遍的东西，但**渲染崩掉**是最常见的那类故障
 * （`run.findings` 上是 undefined 之类），而它一崩就是整根侧栏空白。所以这里把空状态、
 * 有 run 的状态、多仓库三种情况都渲染成 HTML，逐个断言关键文案真的在。
 *
 * 顺带钉住两条"面板不再自己抄一份"的规则：范围走 `describeScope`（提交记录那条路说得出来）、
 * 类别与严重度走 domain 的标签表。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProTesterPanel } from '../src/pro-tester/panel/index.js';
import { ChecksTab } from '../src/pro-tester/panel/tabs/checks.js';

const emptyCall = async () => ({ run: null, parallelism: { available: false, providers: [], reason: '宿主没有 subagents 服务' } });

test('面板能渲染：空状态的引导（两种入口都在）', () => {
  // 空状态也带一份已知状态：静态渲染不跑 effect，不喂它就只能显示"读取中…"。
  const state = { run: null, parallelism: { available: false, providers: [], reason: '宿主没有 subagents 服务' } };
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: emptyCall, state } as never));
  assert.match(html, /测试专家/);
  assert.match(html, /还没有测试/);
  // **两种入口**都要在空状态上看得见，且默认是"按提交记录"那条。
  assert.match(html, /按提交记录/);
  assert.match(html, /按描述/);
  assert.match(html, /先勾一项/);
  assert.match(html, /不可并行/);
  // 方向多选：默认全选（checked），四个方向都看得见。
  assert.match(html, /分析方向（默认全选/);
  assert.match(html, /架构：分层与依赖/);
  assert.match(html, /重复代码（含已分叉）/);
  assert.match(html, /checked/);
});

const runState = () => ({
  run: {
    id: 'run_1',
    title: '换模型的上下文交接',
    scope: { paths: ['desktop/plugins/plugin-agent-mesh'], claim: '会交接上下文' },
    phase: 'verify',
    createdAt: 1,
    updatedAt: 2,
    tasks: [
      { id: 't1', label: '交接链路', area: 'handoff', state: 'running', provider: 'spawn', startedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 3 },
      { id: 't2', label: '平台回合', area: 'platform-turn', state: 'failed', provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: [], evidenceIds: [], commandsRun: 0, error: '探针自己挂了' },
    ],
    findings: [
      {
        id: 'f1',
        title: '切换后没有附交接块',
        kind: 'bug',
        severity: 'blocker',
        area: 'handoff',
        where: 'handoff.ts:120',
        evidenceLevel: 'verified',
        repro: ['node probe.mjs'],
        expected: '附上',
        observed: '没附',
        cause: '判断写反',
        fix: '改成 !switched',
        test: '单测断言首轮带交接块',
        evidenceIds: ['e1'],
        source: 't1',
        at: 1,
      },
      { id: 'f2', title: '怀疑这里没加锁', kind: 'risk', severity: 'minor', area: 'lock', evidenceLevel: 'static', repro: [], cause: '读代码看不到', evidenceIds: [], source: 'host', at: 2 },
    ],
    evidence: [{ id: 'e1', command: 'node probe.mjs', output: 'handoffAttached=false', exitCode: 0, source: 't1', at: 1 }],
    plan: { unit: ['断言首轮带交接块'], e2e: ['真机切一次模型'] },
    events: [{ at: 1, phase: 'dispatch', message: '并行分派 2 个探针' }],
  },
  parallelism: { available: true, providers: ['spawn'] },
});

test('面板能渲染：有 run 时的概览、探针、发现与阶段', () => {
  const state = runState();
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state } as never));
  assert.match(html, /换模型的上下文交接/);
  assert.match(html, /已验证 1/);
  assert.match(html, /仅静态 1/);
  assert.match(html, /交接链路/);
  assert.match(html, /探针自己挂了/);
  assert.match(html, /并行可用/);
  // 阶段条与阶段名走 method/skill.ts 的那一份。
  assert.match(html, /侦察/);
  assert.match(html, /并行分派/);
  // 严重度的中文名走 domain 的标签表（面板不再自己抄）。
  assert.match(html, /阻塞 1/);
  // run 视图里的方向覆盖：两个任务都没带方向 → 全部标"未跑"，补派按钮在。
  assert.match(html, /未跑/);
  assert.match(html, /派探针/);
  // 待检查页签在（带待检查数徽标）。
  assert.match(html, /待检查/);
});

test('待检查页签：两个按钮 + 每条可移除 + 复核状态', () => {
  const run = {
    id: 'run_c',
    title: '待检查',
    scope: { paths: ['src'] },
    phase: 'done',
    createdAt: 1,
    updatedAt: 2,
    tasks: [],
    findings: [
      {
        id: 'f1',
        title: '切换后没有附交接块',
        kind: 'bug',
        severity: 'blocker',
        area: 'handoff',
        where: 'handoff.ts:120',
        evidenceLevel: 'verified',
        repro: ['node probe.mjs'],
        cause: '判断写反',
        evidenceIds: ['e1'],
        source: 'host',
        at: 1,
      },
    ],
    evidence: [{ id: 'e1', command: 'node probe.mjs', output: 'handoffAttached=false', source: 'host', at: 1 }],
    plan: { unit: [], e2e: [] },
    events: [],
    checklist: { results: { f1: { status: 'unfixed', at: 3, note: '仍然没附上' } } },
  };
  const html = renderToStaticMarkup(createElement(ChecksTab, { run, sessionId: 's_1', busy: false, act: async () => undefined } as never));
  assert.match(html, /开始修复/);
  assert.match(html, /校验完成情况/);
  assert.match(html, /切换后没有附交接块/);
  assert.match(html, /仍未修复/);
  assert.match(html, /仍然没附上/);
  assert.match(html, /移除/);
  assert.match(html, /handoff\.ts:120/);
});

test('面板抬头显示提交记录那条路的范围（范围必须有来源）', () => {
  const state = runState();
  state.run.scope = {
    paths: [],
    mode: 'git',
    targets: [
      { repo: '/work/alpha', name: 'alpha', kind: 'branch', ref: 'feature/x', base: 'main', label: '分支 feature/x 相对 main（3 个提交 / 7 个文件）', commits: [], files: ['src/a.ts'] },
    ],
  } as never;
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state } as never));
  assert.match(html, /分支 feature\/x 相对 main/);
  assert.doesNotMatch(html, /范围未指定/);
});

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
