/**
 * dispatch 层单测：真的并行、并发上限、失败隔离、结果回收、范围传递、阶段推进。
 *
 * 这一层测的是"并行加速"这四个字到底成不成立：peak 并发数、单点失败是否拖垮其它、
 * 子代理没指证据时会不会被记成已验证。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { absorbChildResult } from '../src/pro-tester/dispatch/absorb.js';
import { dispatch } from '../src/pro-tester/dispatch/pool.js';
import { dispatchDeps } from './helpers/dispatch-deps.js';
import { parallelism, pickProvider } from '../src/pro-tester/dispatch/provider.js';
import { childPrompt, CHILD_OUTPUT_SCHEMA } from '../src/pro-tester/dispatch/prompt.js';
import { contractCheckRecipe } from '../src/pro-tester/method/contract-check.js';
import { createRun } from '../src/pro-tester/persistence/mutations.js';
import { STRATEGY_IDS } from '../src/pro-tester/domain/strategy.js';
import { scanRepos } from '../src/pro-tester/git/scan.js';
import { expandTargets } from '../src/pro-tester/git/targets.js';
import { strategyList } from '../src/pro-tester/analysis/registry.js';
import { fakeParent, fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { makeAnalysisFixture } from './helpers/analysis-fixture.js';
import { makeRepo } from './helpers/git-repo.js';
import { testWebRecipe } from './helpers/web-recipe.js';

const step = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('分派真的并行，且一个探针失败不影响其它探针', async () => {
  const run = createRun('并行测试', { paths: ['src'], repo: '/tmp/repo' });
  // 闸门，而不是竞速：三个探针都进到"在飞"里之后才放行——否则机器一忙，"三个同时在飞"就会随机
  // 变红（真事故：冷启动第一次 npm test 报 peak 2 !== 3，测的是落盘抖动而不是并行）。
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const fake = fakeSubagents(({ label }) => (label.includes('会挂的') ? { error: '探针自己挂了' } : { structured: findingsPayload(label) }), { until: gate });

  const dispatched = dispatch(
    dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }),
    {
      tasks: [
        { label: 'A 交互', area: 'a', prompt: '跑 A' },
        { label: 'B 平台', area: 'b', prompt: '跑 B' },
        { label: 'C 会挂的', area: 'c', prompt: '跑 C' },
      ],
      concurrency: 3,
      wait: true,
    },
  );
  // 等三个都开起来（闸门卡着它们），此刻 peak 必然是 3。
  for (let tick = 0; tick < 200 && fake.labels.length < 3; tick += 1) await step(5);
  assert.equal(fake.labels.length, 3, '三个探针都要放出去');
  assert.equal(fake.peak, 3, '三个探针必须同时在飞——这才是并行');
  release();
  const result = await dispatched;

  assert.equal(result.provider, 'spawn');
  assert.equal(result.started.length, 3);
  assert.equal(run.tasks.length, 3);

  const byLabel = new Map(run.tasks.map((task) => [task.label, task]));
  assert.equal(byLabel.get('A 交互')?.state, 'ok');
  assert.equal(byLabel.get('B 平台')?.state, 'ok');
  assert.equal(byLabel.get('C 会挂的')?.state, 'failed');
  assert.match(byLabel.get('C 会挂的')?.error ?? '', /探针自己挂了/);

  // 两个成功的探针各带回一条已验证 + 一条仅静态。
  assert.equal(run.tasks.filter((task) => task.state === 'ok').every((task) => task.findingIds.length === 2), true);
  assert.equal(run.findings.filter((finding) => finding.evidenceLevel === 'verified').length, 2);
  assert.equal(run.findings.filter((finding) => finding.evidenceLevel === 'static').length, 2);
  assert.equal(run.evidence.length, 2, '每条 commandsRun 归档一条证据');

  // 每条发现都指明了来源任务——面板要靠它把"哪条发现是谁跑出来的"连起来。
  for (const finding of run.findings.filter((item) => item.evidenceLevel === 'verified')) {
    assert.ok(run.tasks.find((task) => task.id === finding.source), '发现必须能回溯到探针');
  }
  assert.ok(run.events.some((event) => event.phase === 'dispatch' && /并行分派 3 个探针/.test(event.message)));
  assert.equal(run.events.filter((event) => event.phase === 'verify').length, 3);
  assert.equal(result.settled.length, 3);
});

test('并发度被尊重：一次只放 concurrency 个探针出去', async () => {
  const run = createRun('并发上限', { paths: [] });
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }), { delayMs: 20 });
  await dispatch(
    dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }),
    { tasks: Array.from({ length: 5 }, (_, index) => ({ label: `T${index}`, area: 'a', prompt: 'p' })), concurrency: 2, wait: true },
  );
  assert.equal(fake.peak, 2);
  assert.equal(run.tasks.length, 5);
  assert.equal(run.tasks.every((task) => task.state === 'ok'), true);
});

test('没有父代理时不派：如实说清是哪条路缺的，不把 undefined 递给子代理驱动', async () => {
  // 那次真事故：面板传 `parent: undefined`，真驱动读 `parent.options` 直接炸
  // （`Cannot read properties of undefined (reading 'options')`），四个探针全挂、0 条命令 0 条发现。
  // 判据放在 dispatch 里：**不允许**把"没有父代理"这件事留给下游去炸。
  const run = createRun('没有父代理', { paths: [] });
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  for (const parent of [undefined, null]) {
    const result = await dispatch(
      dispatchDeps(run, { subagents: fake.seam, parent, signal: new AbortController().signal }),
      { tasks: [{ label: 'X', area: 'a', prompt: 'p' }], wait: true },
    );
    assert.equal(result.started.length, 0, '拿不到父代理就不该建任务');
    assert.match(result.unavailable ?? '', /父代理/);
    assert.equal(run.tasks.length, 0);
    assert.equal(fake.prompts.length, 0, '一个探针都不能放出去');
  }
});

test('宿主没有 subagents 服务时明说不能并行，不假装', async () => {
  const run = createRun('无并行', { paths: [] });
  const result = await dispatch(
    dispatchDeps(run, { subagents: undefined, parent: fakeParent(), signal: new AbortController().signal }),
    { tasks: [{ label: 'X', area: 'a', prompt: 'p' }] },
  );
  assert.equal(result.started.length, 0);
  assert.match(result.unavailable ?? '', /subagents/);
  assert.equal(run.tasks.length, 0);
  assert.equal(parallelism(undefined).available, false);
  assert.equal(parallelism({ list: () => ['spawn'], start: async () => { throw new Error('unused'); } }).available, true);
  // 请求了不存在的提供方：如实说有哪些，而不是静默换一个。
  const picked = pickProvider({ list: () => ['spawn'], start: async () => { throw new Error('unused'); } }, 'claude');
  assert.equal(picked.provider, undefined);
  assert.match(picked.unavailable ?? '', /claude/);
});

test('子代理的发现按来源归到它自己的任务上（absorb 是等级判定最要紧的一步）', () => {
  const run = createRun('来源归属', { paths: [] });
  const task = { id: 't_1', label: 'A', area: 'a', prompt: '', state: 'running' as const, provider: 'spawn', startedAt: 0, findingIds: [], evidenceIds: [], commandsRun: 0 };
  run.tasks.push(task);
  const absorbed = absorbChildResult(run, task, {
    summary: 'A 的结论',
    commandsRun: [{ command: 'pwd', output: '/tmp' }],
    findings: [
      { title: 'A：缺一层', kind: 'architecture', severity: 'major', area: 'a', cause: '分层错了', evidenceIndex: 0 },
      // 指了一条不存在的证据：**不许**被记成已验证。
      { title: 'A：没有证据的一条', kind: 'risk', severity: 'minor', area: 'a', cause: '感觉', evidenceIndex: 7 },
    ],
  });
  assert.equal(absorbed.findingIds.length, 2);
  assert.equal(run.findings[0]?.evidenceLevel, 'verified');
  assert.equal(run.findings[1]?.evidenceLevel, 'static');
  assert.equal(task.commandsRun, 1);
  assert.equal(task.evidenceIds.length, 1);
});

test('探针在跑时阶段是 dispatch，全部回收后是 verify', async () => {
  const run = createRun('阶段推进', { paths: [] });
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }), { delayMs: 20 });
  await dispatch(dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }), { tasks: [{ label: 'A', area: 'a', prompt: 'p' }] });
  assert.equal(run.phase, 'dispatch', '还有探针在飞 → 分派阶段');
  await step(80);
  assert.equal(run.phase, 'verify', '都回收了 → 验证阶段（不是停在 dispatch）');
});

test('run 里存的方向意图被尊重：面板/工具选了哪几个就只派哪几个', async () => {
  const fixture = makeAnalysisFixture();
  const run = createRun('收窄', { paths: [fixture.srcDir], strategies: ['duplication'] });
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  const result = await dispatch(dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }), { wait: true });

  assert.deepEqual(result.started.map((item) => item.strategy), ['duplication']);
  assert.ok(run.evidence.some((item) => item.source === 'facts:duplication'));
  assert.ok(!run.evidence.some((item) => item.source === 'facts:architecture'), '没收窄进来的方向不采事实');

  // 显式传参优先级最高：这次调用要看什么，就按这次调用算。
  const run2 = createRun('覆盖意图', { paths: [fixture.srcDir], strategies: ['duplication'] });
  const fake2 = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  const result2 = await dispatch(dispatchDeps(run2, { subagents: fake2.seam, parent: fakeParent(), signal: new AbortController().signal }), { strategies: ['test-gap'], wait: true });
  assert.deepEqual(result2.started.map((item) => item.strategy), ['test-gap']);
});

test('不传参数 = 全部方向并行（方向是覆盖面，不是选项）', async () => {
  const fixture = makeAnalysisFixture();
  const run = createRun('全方向', { paths: [fixture.srcDir], claim: 'a 与 b 互相引用时会正常工作' });
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  const result = await dispatch(dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }), { wait: true });

  const { PROBE_STRATEGIES } = await import('../src/pro-tester/domain/strategy.js');
  // 日常模式默认派代码探测全部方向（治理方向在 mode=governance 或显式指定时派）。
  assert.deepEqual(result.started.map((item) => item.strategy).sort(), [...PROBE_STRATEGIES].sort(), '默认每个代码探测方向都要有探针');
  for (const strategy of strategyList().filter((s) => PROBE_STRATEGIES.includes(s.id))) {
    if (!strategy.facts.length) continue;
    assert.ok(run.evidence.some((item) => item.source === `facts:${strategy.id}`), `方向 ${strategy.id} 的事实要归档`);
  }
  assert.ok(!run.evidence.some((item) => item.source === 'facts:implementation'));
  // 声称要进到每个探针的提示词里（实现错误方向靠它选目标）。
  assert.ok(fake.prompts.every((prompt) => /这次要验证的声称/.test(prompt)));
});

test('按策略分派：先采事实、归档成证据、再把 skill + 事实交给探针', async () => {
  const fixture = makeAnalysisFixture();
  const run = createRun('按策略', { paths: [fixture.srcDir] });
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  const result = await dispatch(dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }), { strategies: ['architecture', 'nope'], wait: true });

  assert.equal(result.started.length, 1, '没有登记的方向不该生成探针');
  assert.deepEqual(result.unknownStrategies, ['nope'], '没登记的方向要如实说，不能静默丢掉');
  assert.ok(run.events.some((event) => /没有登记这些分析策略/.test(event.message)));

  const task = run.tasks[0]!;
  assert.equal(task.strategy, 'architecture');
  assert.equal(task.strategyLabel, '架构：分层与依赖');
  assert.ok(task.evidenceIds.length > 0, '事实要归档成证据并挂到任务上');
  assert.ok(run.evidence.some((item) => item.source === 'facts:architecture'), '事实证据的来源要标出来（面板与报告靠它区分"宿主采的"与"探针跑的"）');
  assert.ok(run.events.some((event) => /策略「架构：分层与依赖」采集了 \d+ 条事实/.test(event.message)));
  const prompt = fake.prompts[0] ?? '';
  assert.match(prompt, /你的分析策略：架构：分层与依赖/);
  assert.match(prompt, /宿主已经采集的客观事实/);
  assert.match(prompt, /wc -l/, '规模事实要在提示词里');
  assert.match(prompt, /环|import 边/, '依赖事实要在提示词里');
  assert.match(prompt, /没有跑过的，不叫发现，叫怀疑/, '策略探针同样带着证据纪律');

  // 自定义任务（不带策略）不采事实：事实采集是策略的收益，不是每次分派的固定开销。
  const plainRun = createRun('自定义', { paths: [fixture.srcDir] });
  const plain = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  await dispatch(dispatchDeps(plainRun, { subagents: plain.seam, parent: fakeParent(), signal: new AbortController().signal }), { tasks: [{ label: 'X', area: 'a', prompt: 'p' }], wait: true });
  assert.equal(plainRun.evidence.length, 0);
});

test('选中提交记录时，探针拿到的提示词里带着那个范围', async () => {
  const repo = makeRepo();
  repo.write('scope.txt', 'x\n');
  repo.commit('被选中的那次提交');

  const run = createRun('范围传递', { paths: [], mode: 'git' });
  const scan = await scanRepos({ cwd: repo.root });
  run.scope.targets = await expandTargets([{ repo: repo.root, kind: 'commit', ref: 'HEAD' }], scan);

  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  await dispatch(dispatchDeps(run, { subagents: fake.seam, parent: fakeParent(), signal: new AbortController().signal }), { tasks: [{ label: 'A', area: 'a', prompt: '去跑' }], wait: true });

  const prompt = fake.prompts[0] ?? '';
  assert.match(prompt, /被选中的那次提交/, '范围必须进到子代理的提示词里，否则它会自己另挑一处测');
  assert.match(prompt, /scope\.txt/);
  // 提示词与 skill 是同一份纪律；子代理是全新会话，不可能自己去加载 skill。
  assert.match(prompt, /没有跑过的，不叫发现，叫怀疑/);
  assert.match(prompt, /commandsRun/);
  assert.equal(CHILD_OUTPUT_SCHEMA.required.includes('findings'), true);
  // 第三段是"交回前先自校"：无路径那支（本机没有校验器时就是这句）。
  assert.match(childPrompt({ runTitle: 'T', scope: 'src', taskLabel: 'L', taskArea: 'A', taskPrompt: '去跑' }, testWebRecipe(), contractCheckRecipe({ resultPath: '/tmp/draft.json', kind: 'probe' }), '/tmp/draft.json'), /去跑/);
});
