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
import { ProcessTab } from '../src/pro-tester/panel/tabs/process.js';
import { STRATEGY_IDS } from '../src/pro-tester/domain/strategy.js';
import { DirectionPicker } from '../src/pro-tester/panel/direction-picker.js';
import { ALL_DIRECTIONS, DEFAULT_PROBE_DIRECTIONS } from '../src/pro-tester/panel/direction-bar.js';
import { COMMITS_SHOWN, visibleCommits } from '../src/pro-tester/panel/repo-picker.js';

// 面板渲染的共用夹具住在 `helpers/panel-fixture.ts`（两个面板渲染文件共用一份，别各写一遍）。
import { emptyCall, emptyPanelState } from './helpers/panel-fixture.js';

test('面板能渲染：空状态的引导（两种入口都在）', () => {
  const state = emptyPanelState;
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: emptyCall, state } as never));
  assert.match(html, /测试专家/);
  assert.match(html, /<style>[^<]*@keyframes pt-pulse[^<]*\.pt-topbar\{/, 'React 19 SSR 必须把 style 作为单一字符串渲染，不能因多子节点静默丢空样式');
  assert.match(html, /新建测试/);
  // 第一步只选择范围，执行按钮留在第二步，避免跳过配置直接开跑。
  assert.match(html, /下一步/);
  assert.doesNotMatch(html, /开始执行/);
  // **三种统一入口**都要在空状态上看得见，且默认是"按提交记录"那条。
  assert.match(html, /按提交记录/);
  assert.match(html, /按描述/);
  assert.match(html, /治理测试套件/);
  assert.match(html, /先勾一项/);
  assert.match(html, /不可并行/);
  assert.doesNotMatch(html, /这次要执行哪些方向/, '分析方向的配置留在第二步');
  const directions = renderToStaticMarkup(createElement(DirectionPicker, { selected: ALL_DIRECTIONS, onToggle: () => undefined, onSelectPreset: () => undefined }));
  assert.match(directions, /这次要执行哪些方向/);
  assert.match(directions, /测试套件治理/);
  assert.match(directions, /架构：分层与依赖/);
  assert.match(directions, /重复代码（含已分叉）/);
  assert.equal((directions.match(/type="checkbox"[^>]*checked=""/g) ?? []).length, ALL_DIRECTIONS.length);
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
    events: [
      { at: 1, phase: 'dispatch', message: '并行分派 2 个探针' },
      { at: 2, phase: 'verify', message: '任务「交接链路」完成：0 条发现 / 3 条命令', data: { task: 't1' } },
      { at: 3, phase: 'verify', message: '任务「平台回合」结束：探针自己挂了', data: { task: 't2' } },
    ],
  },
  parallelism: { available: true, providers: ['spawn'] },
});

test('面板能渲染：有 run 时的概览、探针、发现与阶段', () => {
  const state = runState();
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state } as never));
  assert.match(html, /换模型的上下文交接/);
  assert.match(html, /已验证 1/);
  assert.match(html, /仅静态 1/);
  assert.match(html, /aria-selected="true"[^>]*>[\s\S]*?分析方向/);
  assert.doesNotMatch(html, /时间线（/, '默认聚焦方向执行，时间线由单独页签打开');
  const timeline = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state, initialTab: 'process' } as never));
  assert.match(timeline, /交接链路/);
  assert.match(timeline, /探针自己挂了/);
  assert.match(html, /并行可用/);
  // 阶段条与阶段名走 method/skill.ts 的那一份。
  assert.match(html, /侦察/);
  assert.match(html, /并行分派/);
  // 严重度的中文名走 domain 的标签表（面板不再自己抄）。
  assert.match(html, /阻塞 1/);
  // run 视图里的方向块：**状态 + 补跑动作**（不再是"勾选 + 重跑"那套表单交互）。
  // 默认 fixture 的两个任务都没带方向 → 五个方向都"没跑过"。
  assert.match(html, new RegExp(`方向：已完成 0 · 失败 0 · 执行中 0 · 未执行 ${DEFAULT_PROBE_DIRECTIONS.length}`), '张数按当前模式策略表走');
  assert.match(html, new RegExp(`补跑未完成的（${DEFAULT_PROBE_DIRECTIONS.length}）`));
  assert.match(html, /未执行/);
  assert.doesNotMatch(html, /type="checkbox"[^>]*checked/, 'run 视图里不再用复选框表达方向（那是新建表单的语义）');
  // 分析方向优先，发现与时间线按需切换；报告仍从表头复制。
  assert.match(html, /发现/);
  assert.match(html, /场景与套件基线/);
  assert.match(html, /复制报告/);
  // 页签文案是按钮文本；阶段条里的「报告」是阶段名（div），不是页签。
  assert.doesNotMatch(html, />报告<\/button>/, '「报告」页签已经去掉（表头那个是「复制报告」，另有用途）');
  assert.doesNotMatch(html, />待检查<\/button>/, '「待检查」页签已经并进「发现」');
});

test('面板会在界面上说清"宿主半是旧代码"：产物比它加载时新 → 提示重启 DSH', () => {
  const base = { run: null, parallelism: { available: true, providers: ['spawn'] } };
  const host = { marker: 'pro-tester-host x', loadedAt: 1_700_000_000_000, bundlePath: '/tmp/lib/index.js', loadedMtime: 1_700_000_000_000, diskMtime: 1_700_000_000_000, stale: false };
  const fresh = renderToStaticMarkup(createElement(ProTesterPanel, { call: emptyCall, state: { ...base, host } } as never));
  assert.doesNotMatch(fresh, /宿主半是旧代码/, '没过期就不该报警');

  const stale = renderToStaticMarkup(createElement(ProTesterPanel, { call: emptyCall, state: { ...base, host: { ...host, diskMtime: 1_700_000_060_000, stale: true } } } as never));
  assert.match(stale, /宿主半是旧代码/, '改了宿主不重启 DSH，面板必须自己说出来');
  assert.match(stale, /要重启 DSH 才生效/);
  assert.match(stale, /加载于/, '两个时间都摆出来，不靠人回忆自己几点启动的');
  assert.match(stale, /\/tmp\/lib\/index\.js/, '把"进程里跑的是哪个文件"写出来：找错目录时这是唯一线索');

  // 老宿主没有这一项：不假装知道，也不报假警。
  const unknown = renderToStaticMarkup(createElement(ProTesterPanel, { call: emptyCall, state: base } as never));
  assert.doesNotMatch(unknown, /宿主半是旧代码/);
});

test('每个方向都跑成过 → 不再显示「重跑」：它不是启动开关', () => {
  const state = runState();
  state.run.tasks = [...STRATEGY_IDS].map((strategy, index) => ({
    id: `t${index}`,
    label: strategy,
    area: strategy,
    strategy,
    state: 'ok',
    provider: 'spawn',
    startedAt: 1,
    endedAt: 2,
    findingIds: [],
    evidenceIds: [],
    commandsRun: 1,
  })) as never;
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state } as never));
  assert.match(html, /已完成/);
  assert.doesNotMatch(html, /补跑/, '全部已完成就没有"补"这件事');
});

test('方向状态分得清"派过"与"跑成了"：挂掉的方向标"没跑成"', () => {
  const state = runState();
  state.run.tasks = [
    { id: 't1', label: '架构', area: 'a', strategy: 'architecture', state: 'ok', provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: [], evidenceIds: [], commandsRun: 1 },
    // 派过但挂了：不能和"跑成了"混在一起（旁边那个「重跑」就是为它出现的）。
    { id: 't2', label: '重复代码', area: 'b', strategy: 'duplication', state: 'failed', provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: [], evidenceIds: [], commandsRun: 0, error: '探针自己挂了' },
  ] as never;
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state } as never));
  assert.match(html, /已完成/);
  assert.match(html, /失败/);
  assert.match(html, /未执行/, '没派过的方向同样看得出来');
  // 没跑成的那两个（duplication + 其余三个没派过的方向之外）会被"补跑"收走：一行汇总 + 一个动作。
  assert.match(html, new RegExp(`方向：已完成 1 · 失败 1 · 执行中 0 · 未执行 ${DEFAULT_PROBE_DIRECTIONS.length - 2}`));
  assert.match(html, new RegExp(`补跑未完成的（${DEFAULT_PROBE_DIRECTIONS.length - 1}）`), '未完成的 = 未执行 + 失败');
  assert.match(html, /补跑/, '没跑成的方向要有一个动作（单方向「补跑」或全局「补跑未完成的」）');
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

test('过程页签：**只有时间线**；点开一条才看详情（状态 / 命令数 / 发现 / 失败原因 / 子会话都在详情里）', () => {
  const state = runState();
  state.run.tasks = [
    { id: 't1', label: '测试缺口', area: '整个仓库', strategy: 'test-gap', strategyLabel: '测试缺口', state: 'failed', provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: [], evidenceIds: [], commandsRun: 0, error: '宿主重启：这次分派断了' },
    { id: 't2', label: '测试缺口', area: '整个仓库', strategy: 'test-gap', strategyLabel: '测试缺口', state: 'running', provider: 'spawn', startedAt: 3, findingIds: [], evidenceIds: [], commandsRun: 4, childId: '9dfc1e6a-1111-2222-3333-444455556666' },
  ] as never;
  state.run.events = [
    { at: 1, phase: 'verify', message: '任务「测试缺口」结束：0 条发现 / 0 条命令', data: { task: 't1' } },
    { at: 2, phase: 'dispatch', message: '并行分派 1 个探针（provider=spawn，并发 4）' },
    { at: 3, phase: 'verify', message: '任务「测试缺口」完成：0 条发现 / 4 条命令', data: { task: 't2' } },
  ] as never;

  const html = renderToStaticMarkup(createElement(ProcessTab, { run: state.run } as never));
  // 只有时间线：两条任务事件都在，最新在上（倒序）。
  assert.ok(html.indexOf('任务「测试缺口」完成：0 条发现 / 4 条命令') < html.indexOf('任务「测试缺口」结束：0 条发现 / 0 条命令'), '时间线倒序：先看刚才发生了什么');
  assert.match(html, /探针 2 个（失败 1 \/ 在跑 1）/, '结局统计只有一份判据（domain/run.ts 的 taskTally）：aborted 不许消失');
  // 默认收着：卡片时代的那堆细节不再无条件铺在页面上。
  assert.doesNotMatch(html, /9dfc1e6a-1111-2222/);

  // 点开**最新那条**：那张旧卡片上的信息都在（状态、命令数、发现数、子会话）。
  const opened = renderToStaticMarkup(createElement(ProcessTab, { run: state.run, initialOpen: 3 } as never));
  assert.match(opened, /执行中/, '状态按最新那次算');
  assert.match(opened, /4 条命令/);
  assert.match(opened, /9dfc1e6a-1111-2222-3333-444455556666/, '子会话 id 要看得见（它挂了时要去那边看日志）');

  // 点开**旧那条**：失败原因在那条事件自己的详情里（没丢，也没混进最新那次）。
  const old = renderToStaticMarkup(createElement(ProcessTab, { run: state.run, initialOpen: 1 } as never));
  assert.match(old, /宿主重启：这次分派断了/);
  assert.doesNotMatch(old, /9dfc1e6a-1111-2222/, '旧那条的详情不掺最新那次的现场');
});
test('方向条：状态 + 动作（不再用复选框表达"重跑哪几个"）', () => {
  const state = runState();
  state.run.tasks = [
    { id: 't1', label: '架构', area: 'a', strategy: 'architecture', state: 'ok', provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: ['f1'], evidenceIds: [], commandsRun: 3 },
    // 同一方向派过两次：先失败、后重跑（任务按派发顺序追加，最新那条决定状态）。
    { id: 't3', label: '重复代码（第一趟）', area: 'b', strategy: 'duplication', state: 'failed', provider: 'spawn', startedAt: 0, endedAt: 1, findingIds: [], evidenceIds: [], commandsRun: 0, error: '探针自己挂了' },
    { id: 't2', label: '重复代码', area: 'b', strategy: 'duplication', state: 'running', provider: 'spawn', startedAt: 2, findingIds: [], evidenceIds: [], commandsRun: 2 },
  ] as never;

  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state } as never));
  assert.match(html, new RegExp(`方向：已完成 1 · 失败 0 · 执行中 1 · 未执行 ${DEFAULT_PROBE_DIRECTIONS.length - 2}`), '状态按每个方向最新一次算（重复代码那次失败被后来那次盖掉了）');
  assert.match(html, /3 条命令 · 1 条发现/, '每个方向带上最新一次的命令数与发现数');
  assert.match(html, /已执行 2 次/, '重新执行过几次要说出来');
  assert.match(html, /重新执行/, '已完成的也能单独再执行一次（按方向，不是全局开关）');
  assert.match(html, /执行中…/, '执行中的那条不给动作');
  assert.equal((html.match(/>补跑</g) ?? []).length, DEFAULT_PROBE_DIRECTIONS.length - 2, '未执行/失败的方向各有一个单方向「补跑」按钮');
});

test('选择范围时历史提交默认只展开 5 条，其余可以原地展开', () => {
  const commits = Array.from({ length: 8 }, (_, index) => ({
    sha: `sha${index}0000000`,
    short: `sha${index}000`,
    subject: `第 ${index + 1} 条提交`,
    author: 'T',
    date: '2026-10-01',
  }));
  const repo = { root: '/work/alpha', name: 'alpha', branch: 'main', uncommitted: null, branches: [], commits };
  const state = { run: null, parallelism: { available: true, providers: ['spawn'] } };
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { state, cwd: '/work', repos: [repo], call: async () => state } as never));

  // 前 5 条在，第 6 条不在（默认收起来）。
  for (let index = 0; index < 5; index += 1) assert.match(html, new RegExp(`第 ${index + 1} 条提交`), `第 ${index + 1} 条该看得见`);
  assert.doesNotMatch(html, /第 6 条提交/, '默认只展开 5 条');
  assert.match(html, /展开全部（还有 3 条）/, '收起时要给出「还有几条」，并把操作口放在列表末尾');
  assert.match(html, /下一步/, '范围选择后进入方向配置');

  // 判据（纯函数）：展开之后是全部——静态渲染点不了，状态翻转的判据在这里钉住。
  assert.equal(visibleCommits(commits, false).length, COMMITS_SHOWN);
  assert.equal(visibleCommits(commits, true).length, 8);
  assert.equal(visibleCommits(commits.slice(0, 3), false).length, 3, '不足 5 条时不该补空');
});

