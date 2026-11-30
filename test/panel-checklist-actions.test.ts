/**
 * 「发现」页动作行的守卫：**三个按钮 + 一颗 ⓘ**。
 *
 * 用户拍过的样子：说明文案不再常驻（真反馈：不用那么多说明文案），收进最右侧那颗说明 icon 的
 * 弹窗；两个动作按钮在"核验中 / 主对话正在干 / 面板动作在飞"时一起进 loading——"点了没反应"与
 * "点了又点"是同一件事的两面。第三个动作「移除已修复」把复核成 fixed 的条目一次移出清单。
 *
 * 判据都不住在这个文件里：要复核的是 domain 的 `verifyTargets`、要修复的是 `fixTargets`（多一类"场景已变"），
 * "已修复"是 `fixedChecks`，
 * "主对话在忙吗"是 `agentWorking`（宿主把活代理的 status 原样带过来，`panel-deps.ts` 只搬不判）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FindingsTab } from '../src/pro-tester/panel/tabs/findings.js';
import { EMPTY_RUN, agentWorking } from '../src/pro-tester/domain/run.js';
import { fixedChecks, fixTargets, verifyTargets } from '../src/pro-tester/domain/checklist.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { panelDeps } from './helpers/panel-deps.js';
import { recordEvidence, recordFinding, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import type { Run } from '../src/pro-tester/domain/types.js';

/** 一条验成"已修复"、一条"仍未修复"：动作行该有的样子（第二条只读过代码 → 仅静态，说明里要带数字）。 */
function runWithBoth(): Run {
  const run = EMPTY_RUN('run_actions', '动作行', { paths: ['src'], mode: 'describe', targets: [] });
  const task = startTask(run, { label: '架构探针', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构：分层与依赖' });
  const evidence = recordEvidence(run, { command: 'grep 已经修好的那条', output: '已经修好的那条', exitCode: 0, source: task.id });
  recordFinding(run, { title: '已经修好的那条', kind: 'bug', severity: 'major', area: 'src', cause: 'c', source: task.id, evidenceIds: [evidence.id] });
  recordFinding(run, { title: '还没修的那条', kind: 'bug', severity: 'major', area: 'src', cause: 'c', source: task.id });
  settleTask(run, task, { state: 'ok' });
  run.checklist = {
    results: {
      [run.findings[0]!.id]: { status: 'fixed', at: 2 },
      [run.findings[1]!.id]: { status: 'unfixed', at: 3 },
    },
  };
  return run;
}

const render = (run: Run, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(FindingsTab, { run, sessionId: 's_1', busy: false, act: async () => undefined, openFinding: '', onToggle: () => undefined, ...extra } as never),
  );

test('动作行：按钮 + 说明 icon；解释文案只在弹窗里，页面上只留动作与状态', () => {
  const run = runWithBoth();
  const html = render(run);
  assert.match(html, /开始修复/);
  assert.match(html, /校验完成情况/);
  assert.match(html, /移除已修复/);
  assert.match(html, /aria-label="说明"/);
  assert.doesNotMatch(html, /只做过静态分析的怀疑/, '解释文案默认不渲染——页面上只留动作与状态');

  const opened = render(run, { initialHelp: true });
  assert.match(opened, /只做过静态分析的怀疑/, '"仅静态"是什么意思写在说明里');
  assert.match(opened, /「移除已修复」把复核成/, '新动作怎么用也写在说明里');
  assert.match(opened, /还要动手的/, '当前清单的说明跟着数字走');
});

test('loading：核验中 / 主对话在干 / 面板动作在飞——两个动作按钮一起转圈并禁用', () => {
  assert.doesNotMatch(render(runWithBoth()), /aria-busy/, '闲着的时候不许转圈');
  for (const flag of ['busy', 'mainWorking']) {
    const html = render(runWithBoth(), { [flag]: true });
    assert.equal((html.match(/aria-busy="true"/g) ?? []).length, 2, `${flag} 时两个动作按钮都该进 loading`);
  }
  // 复核任务在跑：与上面两种同一种 loading（`stats.checking` 从 domain 推，不在面板里重算）。
  const checking = runWithBoth();
  startTask(checking, { label: '复核：已经修好的那条', area: 'src', prompt: 'p', provider: 'spawn', checkOf: checking.findings[0]!.id });
  assert.equal((render(checking).match(/aria-busy="true"/g) ?? []).length, 2, '核验中两个动作按钮都该进 loading');
});

test('「移除已修复」只在清单上真有"已修复"的条目时可点（判据是 domain 的 fixedChecks）', () => {
  const run = runWithBoth();
  assert.equal(fixedChecks(run).length, 1, '只有"已修复"的那一条是目标');
  assert.equal((render(run).match(/disabled/g) ?? []).length, 0, '有已修复的：三个按钮都能点');

  // 一条都没有 → 灰；已经从清单里移掉的不算目标。
  run.checklist = { results: { [run.findings[1]!.id]: { status: 'unfixed', at: 3 } } };
  assert.equal(fixedChecks(run).length, 0);
  assert.equal((render(run).match(/disabled/g) ?? []).length, 1, '一条已修复的都没有：「移除已修复」是灰的');
  run.checklist.results = { ...run.checklist.results, [run.findings[0]!.id]: { status: 'fixed', at: 4 } };
  run.checklist.dismissed = [run.findings[0]!.id];
  assert.equal(fixedChecks(run).length, 0, '已经移出清单的不是「移除已修复」的目标');
});

test('移除就是真的从清单里去掉：默认不显示，点「已移除」那颗标签才看得见（在那里恢复）', () => {
  const run = runWithBoth();
  run.checklist!.dismissed = [run.findings[0]!.id];
  const html = render(run);
  assert.doesNotMatch(html, /已经修好的那条/, '移除的卡片当场消失（不是留一张标着"已移除"的卡占地方）');
  assert.match(html, /已移除 1/, '它现在就是状态那行的一颗筛选标签（从前是顶上单独一颗切换按钮）');
  assert.match(html, /还没修的那条/, '没移除的照旧在');
  assert.doesNotMatch(html, /点开可恢复|回到清单/, '切换按钮与「回到清单」都不画了：看/回都是点标签');

  // 点那颗标签：这一支清单只列被移除的那些，恢复也在这里点。
  const shown = render(run, { initialStatus: 'dismissed' });
  assert.match(shown, /已经修好的那条/);
  assert.match(shown, /恢复/);
  assert.doesNotMatch(shown, /还没修的那条/, '这一支清单不混进还在清单上的条目');
  assert.match(shown, /aria-pressed="true"[^>]*>已移除 1/, '停在那颗标签上（它自己亮着）');
  assert.match(shown, /清单 1/, '「清单」那颗照旧在：点它回到还在清单上的那些');
});

test('清单空但有条目被移除：说清它们在哪、怎么调出来（不用去猜那颗标签）', () => {
  const run = runWithBoth();
  run.checklist!.dismissed = run.findings.map((finding) => finding.id);
  const html = render(run);
  assert.match(html, /清单空了：2 条都在「已移除」里——点上面那颗「已移除 2」看它们/, '空状态指到那颗标签上');
  // 一条都没移除过时，那颗标签根本不画；真停在那一支上也只是空话一句（不是把整份清单又列一遍）。
  assert.match(render(runWithBoth(), { initialStatus: 'dismissed' }), /「已移除」里没有条目。/, '这一支真的空时才说这句');
});

test('宿主把主对话的 status 原样带给面板；判据只有 domain 的 agentWorking 一份', async () => {
  assert.equal(agentWorking('running'), true);
  assert.equal(agentWorking('idle'), false);
  assert.equal(agentWorking(null), false, '读不到就不假装它在忙');

  const d = panelDeps('main-status');
  const idle = await handlePanelEndpoint('pro-tester/state', {}, d);
  assert.equal((idle.value as { main: { status: string } }).main.status, 'idle', '活的父代理：status 原样带过来');
  d.resolveParent = () => ({ status: 'running' });
  const busy = await handlePanelEndpoint('pro-tester/state', {}, d);
  assert.equal((busy.value as { main: { status: string } }).main.status, 'running');
  d.resolveParent = () => undefined;
  const gone = await handlePanelEndpoint('pro-tester/state', {}, d);
  assert.equal((gone.value as { main: { status: string | null } }).main.status, null, '会话不在内存里：如实给 null');
});

test('复核成「场景已变」的条目照样进「开始修复」（它从前两边都不投：不复核，也不再修）', () => {
  const run = EMPTY_RUN('run_obsolete', '场景已变', { paths: ['src'], mode: 'describe', targets: [] });
  recordFinding(run, { title: '判据搬了家的那条', kind: 'bug', severity: 'major', area: 'src', cause: 'c', source: 'probe' });
  run.checklist = { results: { [run.findings[0]!.id]: { status: 'obsolete', at: 9, note: '原文件已经拆掉了' } } };

  assert.equal(verifyTargets(run).length, 0, '复核集合里没有它（场景已变不是"还要复核"）');
  assert.equal(fixTargets(run).length, 1, '修复集合里有它');
  const html = render(run);
  assert.doesNotMatch(html.match(/<button[^>]*>开始修复<\/button>/)![0], /disabled/, '只剩"场景已变"时它照样可点——从前这一刻这颗按钮与整条工单一起消失');
  assert.match(html.match(/<button[^>]*>校验完成情况<\/button>/)![0], /disabled/, '这批已经不复核了：两颗主按钮的目标从今天起不一样');
  assert.match(render(run, { initialHelp: true }), /「场景已变」的那几条会连/, '说明里写清它带着"场景如何改变"的说明与当时的命令一起投');
});

test('需人工确认卡片：直接呈现待确认说明与「确认要修 / 已解决 / 不修」操作项（无需先展开），已决卡片展开可「重新打开」', () => {
  const run = EMPTY_RUN('run_manual', '人工确认', { paths: ['src'], mode: 'describe', targets: [] });
  const { finding } = recordFinding(run, { title: '4 条核心场景待拍板', kind: 'test-gap', severity: 'major', area: 'governance', cause: 'governance.json:3', source: 'probe' });
  run.checklist = { results: { [finding.id]: { status: 'manual', at: 10, note: '请拍板是否纳入 4 条候选场景' } } };

  const collapsed = render(run);
  assert.match(collapsed, /待人工确认/);
  assert.match(collapsed, /请拍板是否纳入 4 条候选场景/);
  assert.match(collapsed, /aria-label="人工确认补充说明"/);
  assert.match(collapsed, />确认要修<\/button>/);
  assert.match(collapsed, />已解决<\/button>/);
  assert.match(collapsed, />不修<\/button>/);

  const expanded = render(run, { openFinding: finding.id });
  assert.equal((expanded.match(/请拍板是否纳入 4 条候选场景/g) ?? []).length, 1, '待人工确认说明已在醒目操作区展示，展开后不重复打印第二遍');

  run.checklist = { results: { [finding.id]: { status: 'wontfix', at: 11, note: '人工确认：决定不修' } } };
  const wontfixExpanded = render(run, { openFinding: finding.id });
  assert.doesNotMatch(wontfixExpanded, />确认要修<\/button>/);
  assert.match(wontfixExpanded, />重新打开<\/button>/, '已标不修的卡片展开后可重新打开放回待检查');
  assert.match(render(run, { initialHelp: true }), /确认要修 \/ 已解决 \/ 不修/);
});
