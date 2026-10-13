/**
 * 页签与能力入口的渲染测试：**探测（过程 / 发现）与测试方案治理**两张脸，外加发现卡片。
 *
 * 页签结构是用户拍过的：从前"发现"与"待检查"是两个页签（同一批数据说两遍），"报告"又把前面所有内容
 * 再抄一遍。现在：发现 = 发现 + 待检查（一条问题一张卡，等级、复核状态、改法、证据、移除都在上面），
 * 报告不再是页签。
 *
 * **方案页签的功能已经清掉**（用户拍的决定）：留页签、写 TODO 占位。所以下面钉的是"这一页只剩说明、
 * 不再有运行入口"。卡片上「用例」那一块（chip / 代码块 / 「跑用例」按钮）在 `panel-finding-case.test.ts`。
 *
 * 这些测试只做最便宜也最值钱的事：喂一份真 run 渲染成 HTML，断言该在的在、不该在的不在——
 * 渲染崩掉（`run.findings` 上是 undefined 之类）是这类面板最常见的故障，一崩就是整根侧栏空白。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GovernancePanel } from '../src/pro-tester/panel/governance.js';
import { ProTesterPanel } from '../src/pro-tester/panel/index.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { recordEvidence, recordFinding, settleTask, startTask } from '../src/pro-tester/persistence/mutations.js';
import { renderFindings, runWithFindings } from './helpers/panel-fixture.js';

test('发现页签：一条问题一张卡——等级、复核状态、证据、移除都在上面', () => {
  const run = runWithFindings();
  run.checklist = { results: { [run.findings[0]!.id]: { status: 'unfixed', at: 3, note: '仍然没附上' } } };
  const html = renderFindings(run);

  // 抬头就是那几行**筛选标签**（真反馈："开头的发现(52)就不需要了…直接做成筛选标签即可"）：
  // 总数在「清单」那颗上，等级、复核状态、用例覆盖各是一颗能点的标签。
  assert.match(html, /按状态/);
  assert.match(html, /按证据/);
  assert.match(html, /清单 2/, '抬头给总数：还在清单上的是 2 条');
  assert.match(html, /已验证 1/);
  assert.match(html, /仅静态 1/);
  assert.match(html, /有用例 0/, '用例覆盖也在标签上（这里一条都没有）');
  assert.match(html, /待检查 1/);
  assert.match(html, /仍未修复 1/);
  assert.doesNotMatch(html, /发现（2）|已验证 1 ·/, '旧的标题与那行只读统计文字都不再画了');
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
  assert.doesNotMatch(html, /待检查 \d/, '一条待检查都没有：那颗标签根本不画（0 的标签只会占地方）');
  assert.match(html, /已修复 1/);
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
  assert.doesNotMatch(html, /按状态|按证据/, '一条发现都没有：没有可筛的，标签行不画（只剩那句人话）');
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
  assert.match(html, /核验中 1 条/, '面板上也要有一句总数——抬头那行统计没了，这句是它的落脚点');
  assert.match(renderFindings(run, { initialHelp: true }), /正在核验 1 条/, '说明里给一句总数，不用去「过程」数大任务');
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
  // 四行：**按状态**（含「清单 / 已移除」）+ **按证据** + **按类别**（与卡片上的 chip 逐字相同）+ **按方向**（哪个探针找的）。
  assert.match(html, /按状态/);
  assert.match(html, /按证据/);
  assert.match(html, /按类别/);
  assert.match(html, /按方向/);
  assert.match(html, /全部 2/);
  assert.match(html, /架构：分层与依赖 1/);
  assert.match(html, /宿主 1/);
  assert.match(html, /实现错误 1/, '类别那行用的是卡上同一套词（kindLabel）');
  assert.match(html, /风险 1/);
  assert.match(html, /aria-pressed="true"[^>]*>全部 2/, '每行都有自己的「全部」：清自己这一根轴，不用去够别处的按钮');

  // 卡片上也要有**方向标签**：筛选按方向、卡片只显示类别的话，人会以为"筛错了"（真反馈：筛选项和结果的 tag 不匹配）。
  assert.match(html, />架构：分层与依赖</, '卡上带方向标签（与筛选行同一根轴）');
  assert.match(html, /重复代码|风险|实现错误|测试缺口/, '类别标签照旧在——两根轴：方向=谁找的，类别=什么种类的问题');

  // 筛选后的清单：只剩这个方向的条目；页面上只留一行"筛选中"，两根轴的区别在说明里。
  const arch = renderFindings(run, { initialDirection: '架构：分层与依赖', initialHelp: true });
  assert.match(arch, /筛选中：.*架构：分层与依赖.*（1 条）/);
  assert.match(arch, /一个方向可以找出任何类别的问题/, '两根轴怎么分辨——说明里写清（页面上不再铺一段）');
  assert.match(arch, /切换后没有附交接块/);
  assert.doesNotMatch(arch, /怀疑这里没加锁/, '别的方向的条目不该出现在筛选后的清单里');
  assert.match(arch, /清单 1/, '其余的轴跟着收窄：这一批只剩 1 条（分面计数，不是永远显示整份 run 的数）');

  // 没有那条方向：筛选行不出现（一条发现时没什么可筛的）。
  const single = EMPTY_RUN('run_one', '单条', { paths: [] });
  recordFinding(single, { title: '唯一一条', kind: 'bug', severity: 'minor', area: 'a', cause: 'c', source: 'host' });
  assert.doesNotMatch(renderFindings(single), /按方向|按类别/, '只有一个取值的那几行不画（点了也只是原地不动）');
});

test('测试方案治理是**能力级**入口（与探测同级，仍在测试专家里）：四个数字 + 开始治理都在', () => {
  const state = {
    repo: '/work/alpha',
    scenarios: [
      { id: 'sc_1', name: '新用户下单到支付成功', steps: ['加购', '下单', '支付'], status: 'confirmed', coveredBy: ['e2e/checkout.spec.ts'], at: 1 },
      { id: 'sc_2', name: '退款到账', steps: ['申请退款', '审核', '到账'], status: 'confirmed', at: 2 },
      { id: 'sc_3', name: '优惠券叠加', steps: ['领券', '下单'], status: 'proposed', at: 3 },
    ],
    coverage: { e2e: 0.62, total: 0.8, command: 'npx c8 npm run e2e', output: '62% / 80%', at: 4 },
    updatedAt: 5,
  };
  const html = renderToStaticMarkup(createElement(GovernancePanel, { call: async () => state, cwd: '/work/alpha', state } as never));
  assert.match(html, /测试方案治理/);
  assert.match(html, /场景数量/);
  assert.match(html, /场景覆盖率/);
  assert.match(html, /端到端覆盖率/);
  assert.match(html, /总覆盖率/);
  assert.match(html, /开始治理/);
  // 场景流程：步骤按顺序连起来，缺口那条要点名（已确认 + 没有 coveredBy）。
  assert.match(html, /加购/);
  assert.match(html, /→/);
  assert.match(html, /缺口 1 个：退款到账/);
  // 待确认的候选要能当场拍板（人的判断不必绕模型）。
  assert.match(html, /这条要做/);
  assert.match(html, /不需要/);
  assert.match(html, /62% &lt; 70%（还差 8%）/, '没达标要把差多少说出来（HTML 里 `<` 是转义的）');
});

test('**没有 run 也要能进测试方案治理**（真 bug：它原来在"已经有 run"那一支里，于是看不到）', () => {
  const state = { run: null, parallelism: { available: false, providers: [], reason: '没有子代理' } };
  const html = renderToStaticMarkup(createElement(ProTesterPanel, { call: async () => state, state, cwd: '/work/alpha' } as never));
  // 能力切换在最外层：空会话（面板显示的是新建表单）也看得到它。
  assert.match(html, /探测/, '能力切换要在（哪怕还没有 run）');
  assert.match(html, /测试方案治理/);
  assert.match(html, /新建并开跑|开始执行/, '默认仍然是探测那一侧的入口（新建表单）');
  // 入口是"去哪一项能力"，不该带数字徽标（数字属于那一项能力自己的抬头）。
  assert.doesNotMatch(html, /测试方案治理\s*\d/, '能力入口上不许有数字');
});

test('治理刚打开时不撒谎：场景 0 个 → 场景覆盖率是「未开始」，不是 100%', () => {
  const state = { repo: '/work/alpha', scenarios: [], updatedAt: 0 };
  const html = renderToStaticMarkup(createElement(GovernancePanel, { call: async () => state, cwd: '/work/alpha', state } as never));
  assert.match(html, /未开始/, '还没谈覆盖就说"未开始"');
  assert.doesNotMatch(html, /100%/, '一个场景都没确认时不许显示 100%（会被读成已达标）');
  assert.match(html, /还没有场景/, '说清下一步：先设计业务链路再与用户确认');
});
