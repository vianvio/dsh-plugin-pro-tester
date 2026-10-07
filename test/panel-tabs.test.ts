/**
 * 三个页签的渲染测试：**过程 / 发现 / 方案**。
 *
 * 这里的页签结构是用户拍过的：从前"发现"与"待检查"是两个页签（同一批数据说两遍），
 * "方案"又一页一页地列每条问题的改法（那是把清单再说一遍），"报告"又把前面所有内容再抄一遍。
 * 现在：发现 = 发现 + 待检查（一条问题一张卡，等级/复核状态/改法/能抓住它的测试/证据/移除都在上面），
 * 方案 = 从这批发现推出来的**测试方案**（单测 + 端到端：测哪条路径、造什么输入、断言什么），
 * 报告不再是页签。
 *
 * 这些测试只做最便宜也最值钱的事：喂一份真 run 渲染成 HTML，断言该在的在、不该在的不在——
 * 渲染崩掉（`run.findings` 上是 undefined 之类）是这类面板最常见的故障，一崩就是整根侧栏空白。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FindingsTab } from '../src/pro-tester/panel/tabs/findings.js';
import { PlanTab } from '../src/pro-tester/panel/tabs/plan.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { recordEvidence, recordFinding, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import type { Run } from '../src/pro-tester/domain/types.js';

/** 一份"有探针、有发现、有方案"的 run：两个页签都用它。 */
function runWithFindings(): Run {
  const run = EMPTY_RUN('run_tabs', '三种页签', { paths: ['src'], repo: '/work/repo', mode: 'describe', targets: [] });
  const task = startTask(run, { label: '架构探针', area: 'src', prompt: 'p', provider: 'spawn', strategy: 'architecture', strategyLabel: '架构：分层与依赖' });
  const evidence = recordEvidence(run, { command: 'node probe.mjs', output: 'handoffAttached=false', exitCode: 0, source: task.id });
  recordFinding(run, {
    title: '切换后没有附交接块',
    kind: 'bug',
    severity: 'blocker',
    area: 'handoff',
    where: 'handoff.ts:120',
    cause: '判断写反',
    repro: ['node probe.mjs'],
    expected: '附上交接块',
    observed: '没附',
    fix: '改成 !switched',
    test: '单测断言首轮带交接块',
    source: task.id,
    evidenceIds: [evidence.id],
  });
  // 这一条故意什么都不写：卡片上要说清"还缺改法 / 还缺能抓住它的测试"。
  recordFinding(run, { title: '怀疑这里没加锁', kind: 'risk', severity: 'minor', area: 'lock', cause: '读代码看不到', source: 'host' });
  settleTask(run, task, { state: 'ok' });
  run.plan.unit.push({ id: 'plan_u1', title: '断言首轮带交接块', code: "test('首轮带交接块', () => { assert.ok(true); });", target: 'test/handoff.test.ts' });
  run.plan.e2e.push({ id: 'plan_e1', title: '真机切一次模型', code: "test('切换后仍能继续', async () => { ok = await realSwitch(); assert.equal(ok, true); });" });
  return run;
}

const renderFindings = (run: Run, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(FindingsTab, { run, sessionId: 's_1', busy: false, error: '', act: async () => undefined, openFinding: '', onToggle: () => undefined, ...extra } as never),
  );

test('发现页签：一条问题一张卡——等级、复核状态、证据、移除都在上面', () => {
  const run = runWithFindings();
  run.checklist = { results: { [run.findings[0]!.id]: { status: 'unfixed', at: 3, note: '仍然没附上' } } };
  const html = renderFindings(run);

  assert.match(html, /发现（2）/);
  assert.match(html, /已验证 1 · 仅静态 1 · 待检查 1 · 已修复 0 · 仍未修复 1/);
  assert.match(html, /切换后没有附交接块/);
  assert.match(html, /仍未修复/, '复核结论就在卡片上（不再需要切到另一个页签）');
  assert.match(html, /移除/);
  assert.ok(html.indexOf('切换后没有附交接块') < html.indexOf('怀疑这里没加锁'), '能复现的排在前面');

  // 展开：证据与复核说明都要看得见。
  const opened = renderFindings(run, { openFinding: run.findings[0]!.id });
  assert.match(opened, /node probe\.mjs/);
  assert.match(opened, /handoffAttached=false/);
  assert.match(opened, /仍然没附上/);
  // 改法与"能抓住它的测试"跟着这条问题走（展开可见）：离开问题单独排一页就是把清单再说一遍。
  assert.match(opened, /改成 !switched/);
  assert.match(opened, /单测断言首轮带交接块/);

  // 没写的那一半要明说：缺了测试这一条，改完还会回来。
  const missing = renderFindings(run, { openFinding: run.findings[1]!.id });
  assert.match(missing, /还没写（要告诉模型怎么改）/);
  assert.match(missing, /还没写——缺这一条，改完还会回来/);
});

test('发现页签：三个动作都不许"点了没反应"（有回话、没有可做的就禁用；说明收进 ⓘ）', () => {
  const run = runWithFindings();
  const html = renderFindings(run);
  assert.match(html, /开始修复/);
  assert.match(html, /校验完成情况/);
  assert.match(html, /移除已修复/);
  assert.match(html, /aria-label="说明"/, '解释文案收成一颗说明 icon：点开才看');
  assert.doesNotMatch(html, /条数多时分批派/, '解释文案默认不占版面（说明弹窗里才有）');
  assert.match(renderFindings(run, { initialHelp: true }), /条数多时分批派，批与批自动接续，不用再点/, '分批只是资源节奏：点一次就要复核到底');
  // 两个动作可点；「移除已修复」这时没有目标（一条已修复的都没有），是灰的。
  assert.equal((html.match(/disabled/g) ?? []).length, 1, '有待检查项且不忙时，两个动作按钮都该是可点的');

  // 全部移除、没有要动手的：三个动作都该禁用（点不动总比点了没反应好）。
  const idle = runWithFindings();
  idle.checklist = { dismissed: idle.findings.map((finding) => finding.id) };
  const idleHtml = renderFindings(idle, { initialHelp: true });
  assert.match(idleHtml, /disabled/);
  assert.match(idleHtml, /已移除 2 条/);
});

test('发现页签：只剩「仍未修复」时，「校验完成情况」照样能点（修完就要靠它验）', () => {
  const run = runWithFindings();
  // 两条都有结论：一条仍未修复、一条已修复 —— 这正是"修完之后"的形状。
  run.checklist = {
    results: {
      [run.findings[0]!.id]: { status: 'unfixed', at: 1, note: '还在' },
      [run.findings[1]!.id]: { status: 'fixed', at: 2 },
    },
  };
  const html = renderFindings(run);
  assert.match(html, /待检查 0/);
  assert.match(html, /仍未修复 1/);
  assert.doesNotMatch(html, /disabled/, '有待复核的"仍未修复"条目时，按钮不该是灰的');

  // 全部已修复：确实没有要复核的了，按钮禁用。
  run.checklist = { results: { ...run.checklist.results, [run.findings[0]!.id]: { status: 'fixed', at: 3 } } };
  assert.match(renderFindings(run), /disabled/);
});

test('发现页签：派复核失败时，把那句宿主原话显示出来（不自己猜原因）', () => {
  const run = runWithFindings();
  const html = renderFindings(run, { error: '没有要复核的条目：待检查与仍未修复都是空的（清单空了，或全部复核成已修复了）。' });
  assert.match(html, /没有要复核的条目/);
  assert.match(html, /宿主说：/);
});

test('发现页签空状态：说人话，不白屏', () => {
  const empty = EMPTY_RUN('run_empty', '空', { paths: [], mode: 'describe', targets: [] });
  const html = renderFindings(empty);
  assert.match(html, /还没有记录发现/);
  assert.match(html, /发现（0）/);
});

test('方案页签：每条是**可执行的用例代码**，带「运行」按钮（不是文字描述）', () => {
  const run = runWithFindings();
  const html = renderToStaticMarkup(createElement(PlanTab, { run, act: async () => ({ exitCode: 0 }), sessionId: 's_1' } as never));
  assert.match(html, /单测 1 · 端到端 1 · 可运行 2 · 已执行 0/);
  assert.match(html, /单元测试（1）/);
  assert.match(html, /端到端（1）/);
  assert.match(html, /断言首轮带交接块/);
  assert.match(html, /test\/handoff\.test\.ts/, '落盘位置要写出来（点了运行它会真写进去）');
  assert.match(html, /运行/, '有代码的条目要能一键跑');
  assert.match(html, /尚未执行/);
  // 代码默认收着：先看标题与结果，想看代码再展开。
  assert.doesNotMatch(html, /assert\.ok\(true\)/);
  const opened = renderToStaticMarkup(createElement(PlanTab, { run, act: async () => ({ exitCode: 0 }), sessionId: 's_1' } as never));
  assert.match(opened, /运行/);

  // 改法是发现记录的内容（发现卡展开可见、报告里也带）：方案页不转述。
  assert.doesNotMatch(html, /改成 !switched/);
  assert.doesNotMatch(html, /切换后没有附交接块/);
});

test('方案页签：只有描述、没有代码的条目要**标出来**（跑不了就不假装能跑）', () => {
  const run = runWithFindings();
  run.plan.unit.push({ id: 'plan_u2', title: '只写了句描述', code: '' });
  const html = renderToStaticMarkup(createElement(PlanTab, { run, act: async () => ({ exitCode: 0 }) } as never));
  assert.match(html, /还只是描述（没有可执行代码）/);
  assert.match(html, /可运行 2/);
  assert.match(html, /有 1 条还只是描述/);
});

test('方案页签：跑过的条目显示通过/失败 + 时间（结论来自真跑，不是自称）', () => {
  const run = runWithFindings();
  run.plan.e2e[0]!.run = { at: Date.now(), exitCode: 1, evidenceId: 'ev_1', command: 'node --test x' };
  const html = renderToStaticMarkup(createElement(PlanTab, { run, act: async () => ({ exitCode: 0 }) } as never));
  assert.match(html, /失败 exit 1/);
  assert.match(html, /失败 1/);
});

test('方案页签空状态：说清"还没记"，并要求**带代码**', () => {
  const empty = EMPTY_RUN('run_plan_empty', '空方案', { paths: [], mode: 'describe', targets: [] });
  const html = renderToStaticMarkup(createElement(PlanTab, { run: empty } as never));
  assert.match(html, /单测 0 · 端到端 0 · 可运行 0/);
  assert.match(html, /还没记测试方案/);
  assert.match(html, /tester_plan/);
  assert.match(html, /不是描述/);
});

test('发现页签：正在核验的那条带逐条 loading，核验没跑成的那条说清"没验成"', () => {
  const run = runWithFindings();
  const [first, second] = run.findings;
  // 一条在飞（复核任务派出去了、还没落定），一条上次没跑成。
  const running = startTask(run, { label: '复核：切换后没有附交接块', area: 'handoff.ts:120', prompt: 'p', provider: 'spawn', checkOf: first!.id });
  const failed = startTask(run, { label: '复核：怀疑这里没加锁', area: 'lock', prompt: 'p', provider: 'spawn', checkOf: second!.id });
  settleTask(run, failed, { state: 'failed', error: '复核子代理挂了' });

  const html = renderFindings(run);
  assert.match(html, /核验中…/, '在跑的那一条要自己亮着——这是"具体哪几条在验"的答案');
  assert.equal((html.match(/aria-busy="true"/g) ?? []).length, 2, '核验中：两个动作按钮都进 loading（现在别再点了）');
  assert.match(renderFindings(run, { initialHelp: true }), /正在核验 1 条/, '说明里给一句总数，不用去「过程」数大任务');
  assert.match(html, /核验中 1/, '统计行里也要有');
  assert.match(html, /核验失败/, '派出去过 ≠ 验过了：失败的那条要说出来，它仍是待检查');

  // 没跑成的那条：展开要能看到**原因**（不能让人去「过程」里自己找）。
  const failedOpened = renderFindings(run, { openFinding: second!.id });
  assert.match(failedOpened, /最近一次核验失败/);
  assert.match(failedOpened, /复核子代理挂了/, '原因直接摆在卡片上');
  assert.match(failedOpened, /一次都没验成/);
  assert.match(html, /移除/);

  // 在跑的那条：展开能看到是哪一次任务。
  const opened = renderFindings(run, { openFinding: first!.id });
  assert.match(opened, /正在核验这条/);
  assert.match(opened, new RegExp(running.id));

  // 落定（跑完了）就不该再亮着；没跑成的那条要如实留下"上次没验成"。
  settleTask(run, running, { state: 'ok' });
  const settled = renderFindings(run);
  assert.doesNotMatch(settled, /核验中…/);
  assert.match(settled, /核验失败/);
});

test('发现页签：按分析方向筛选 + 每行计数（判据与报告同一份）', () => {
  const run = runWithFindings();
  // 两条发现各有来源：一条来自架构探针、一条来自宿主。
  run.tasks.push({ id: 't_arch', label: '架构：分层与依赖', area: 'src', prompt: '', strategy: 'architecture', strategyLabel: '架构：分层与依赖', state: 'ok', provider: 'spawn', startedAt: 1, endedAt: 2, findingIds: [run.findings[0]!.id], evidenceIds: [], commandsRun: 1 } as never);
  run.findings[0]!.source = 't_arch';

  const html = renderFindings(run);
  // 两行：**按类别**（与卡片上的 chip 逐字相同）+ **按方向**（哪个探针找的）。
  assert.match(html, /按类别/);
  assert.match(html, /按方向/);
  assert.match(html, /全部 2/);
  assert.match(html, /架构：分层与依赖 1/);
  assert.match(html, /宿主 1/);
  assert.match(html, /实现错误 1/, '类别那行用的是卡上同一套词（kindLabel）');
  assert.match(html, /风险 1/);
  assert.match(html, /aria-pressed="true"[^>]*>全部 2/, '默认选中的是"全部"');

  // 卡片上也要有**方向标签**：筛选按方向、卡片只显示类别的话，人会以为"筛错了"（真反馈：筛选项和结果的 tag 不匹配）。
  assert.match(html, />架构：分层与依赖</, '卡上带方向标签（与筛选行同一根轴）');
  assert.match(html, /重复代码|风险|实现错误|测试缺口/, '类别标签照旧在——两根轴：方向=谁找的，类别=什么种类的问题');

  // 筛选后的清单：只剩这个方向的条目；页面上只留一行"筛选中"，两根轴的区别在说明里。
  const arch = renderFindings(run, { initialDirection: '架构：分层与依赖', initialHelp: true });
  assert.match(arch, /筛选中：.*架构：分层与依赖.*（1 条）/);
  assert.match(arch, /一个方向可以找出任何类别的问题/, '两根轴怎么分辨——说明里写清（页面上不再铺一段）');
  assert.match(arch, /切换后没有附交接块/);
  assert.doesNotMatch(arch, /怀疑这里没加锁/, '别的方向的条目不该出现在筛选后的清单里');
  assert.match(arch, /发现（2）/, '抬头还是这份清单的总数（筛选只动清单，不动统计口径）');

  // 没有那条方向：筛选行不出现（一条发现时没什么可筛的）。
  const single = EMPTY_RUN('run_one', '单条', { paths: [] });
  recordFinding(single, { title: '唯一一条', kind: 'bug', severity: 'minor', area: 'a', cause: 'c', source: 'host' });
  assert.doesNotMatch(renderFindings(single), /按方向筛选/);
});
