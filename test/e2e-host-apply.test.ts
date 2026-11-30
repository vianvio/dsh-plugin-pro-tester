/**
 * 端到端（一）：**构建产物真的能装上去**。
 *
 * 用 `lib/index.js`（不是源码）+ 一个最小假宿主，走三件在别人的机器上最容易坏的事：
 *
 * 1. 九个工具、skill、面板通道三处注册面都上齐（少一处就是"装了但什么都没有"）；
 * 2. 面板那条**真 HTTP 路由**能走通：POST `{type:'client-request'}` 一路到 store 再读回来；
 * 3. 方法论能注册进 **DSH 自己的 skill 注册表**，并按名字取回正文。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeHost, invoker, loadBuiltHost } from './helpers/built-host.js';
import { checkPayload, fakeParent, fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { PROBE_STRATEGIES } from '../src/pro-tester/domain/strategy.js';
import { runCaseRequest } from '../src/pro-tester/domain/panel-endpoints.js';

test('构建产物的宿主半能 apply：注册 skill、九个工具与面板通道', async (t) => {
  const host = await loadBuiltHost();
  // 没构建过就**如实记成 skipped**。这里原来是 `return`——node:test 里从测试体 return 等于**通过**，
  // 于是"跳过"会被报成绿的一条（真事故：`mv lib` 之后 4 条全绿、0 断言）。
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  const fake = fakeHost();
  host.apply(fake.ctx as never);

  assert.deepEqual(fake.tools.sort(), ['tester_coverage', 'tester_dispatch', 'tester_finding', 'tester_report', 'tester_resolve', 'tester_run', 'tester_status', 'tester_strategies', 'tester_targets']);
  assert.equal(fake.skills.length, 1);
  assert.equal(fake.skills[0]!.name, 'pro-tester');
  assert.match(fake.skills[0]!.content, /没有跑过的，不叫发现，叫怀疑/);
  assert.equal(typeof fake.skills[0]!.whenToUse, 'string');
  assert.ok(fake.routes.length >= 1, '面板通道要挂上一条路由（挂不上就是"面板打不开"）');
  assert.deepEqual(host.inject, ['tools', 'connection', 'webServer']);

  // 卸载清理生命周期：dispose 后路由被注销且不会残留活跃路由。
  fake.dispose();
  assert.equal(fake.registered.length, 0, '插件卸载时必须注销 webServer 路由');
});

test('面板那条真 HTTP 路由走得通：新建 → 读状态 → 出报告', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  const fake = fakeHost();
  host.apply(fake.ctx as never);
  const route = fake.registered[0]!;

  const invoke = await invoker(route);

  // 工作区给临时目录：面板「复制报告」会把报告**真写进** `<工作区>/.pro-tester/reports/`，
  // 不给它就会写进跑测试的这个仓库（那正是落点判据该被测出来的地方）。
  const cwd = mkdtempSync(join(tmpdir(), 'built-report-'));
  const created = await invoke('pro-tester/new', { title: '从面板开的', paths: ['x'], cwd });
  assert.equal(created.status, 200);
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');
  assert.equal(created.result.value.run.title, '从面板开的');
  // 新建 = 开跑：这个假宿主有子代理服务但没有 agents 服务（拿不到父代理），所以派不出去——
  // 那是**如实记下来的失败**，不是新建失败：run 得留下来，原因在时间线里。
  assert.equal(created.result.value.autoDispatch.started, false);
  assert.match(created.result.value.autoDispatch.reason, /主会话|父代理/);
  assert.match(JSON.stringify(created.result.value.run.events), /自动开跑失败/);

  const state = await invoke('pro-tester/state', {});
  assert.equal(state.result.value.run.title, '从面板开的');
  assert.equal(state.result.value.parallelism.available, true, '面板要能告诉用户"这台宿主能不能并行"');

  // 面板「复制报告」顺带把报告落盘（同一个落点、同一份内容）：面板据此显示"落在哪"。
  const report = await invoke('pro-tester/report', { cwd });
  assert.match(report.result.value.report, /从面板开的/);
  const saved = (report.result.value as { saved?: { path: string; error?: string } }).saved;
  assert.ok(saved && !saved.error, `报告要真的落盘：${saved?.error ?? '没有 saved 字段'}`);
  const file = saved!.path;
  assert.equal(existsSync(file), true, `报告文件不在：${file}`);
  assert.match(readFileSync(file, 'utf8'), /从面板开的/, '落盘的就是那一份 Markdown');
  assert.match(file, /\.pro-tester[\\/]reports[\\/]/, '落点是项目目录里的 .pro-tester/reports/（绝对路径）');
});

/** 线上形状与 DSH 的 rpcFetchHandler 一致：POST 一个 client-request 到那条真路由。 */

test('构建产物：一次「校验完成情况」把待检查项复核到底（分批 + 自动接续，不是只跑第一批）', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  // 探针各回两条**不同**的发现（用任务名当标签：同名发现会被去重，那样就测不到"分批"了）；
  // 复核回封闭契约的结论。
  const fake = fakeSubagents(({ label, prompt }) => (prompt.includes('你在做一次**复核**') ? { structured: checkPayload(prompt) } : { structured: findingsPayload(label) }));
  const liveAgent = fakeParent();
  const agents = { get: (id: unknown) => (String(id) === 'session-abc' ? liveAgent : undefined), roots: () => [liveAgent] };
  const built = fakeHost({ seam: fake.seam, agents });
  host.apply(built.ctx as never);
  const invoke = invoker(built.registered[0]!);
  const runNow = async () => (await invoke('pro-tester/state', { sessionId: 'session-abc' })).result.value.run;

  // 新建 = 开跑：每个方向各回两条发现（方向数随策略表走，这里不写死）。
  const created = await invoke('pro-tester/new', { title: '校验到底', sessionId: 'session-abc' });
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');
  for (let tick = 0; tick < 400; tick += 1) {
    const run = await runNow();
    // 探针都落定（这会儿还没派复核任务，见下）：判据用 state，不用 `checkOf`——面板读侧那条
    // 契约只送画得出来的字段，`checkOf` 不在其中（见 `domain/panel-payload.ts`）。
    if (run && run.tasks.every((task: { state: string }) => task.state === 'ok')) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const start = await runNow();
  // 「校验完成情况」在这之后才派：此刻 tasks 里全是探针。
  const probes = start.tasks;
  assert.ok(probes.length >= 5, `默认把方向全放出去（实际 ${probes.length} 个）`);
  assert.equal(start.findings.length, probes.length * 2, '每个探针两条发现 → 待检查项就是这么多');

  const verify = await invoke('pro-tester/verify', { sessionId: 'session-abc' });
  assert.equal(verify.result.ok, true, verify.result.error?.message ?? '');
  const value = verify.result.value as { dispatched: number; remaining: number };
  assert.equal(value.dispatched, 6, '默认每批 6 条');
  assert.equal(value.remaining, start.findings.length - 6, '剩下的由宿主后台自动接续——不是让用户再点一次');

  // 等它自己跑完：每条都要有结论，且复核任务恰好等于待检查项数（分批不会重派）。
  for (let tick = 0; tick < 600; tick += 1) {
    const run = await runNow();
    if (Object.keys(run?.checklist?.results ?? {}).length >= start.findings.length) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const done = await runNow();
  assert.equal(Object.keys(done.checklist.results).length, start.findings.length, '每一条都复核出了结论');
  assert.equal(done.tasks.length - probes.length, start.findings.length, '复核任务数 = 待检查项数（不重派）：探针之外的任务总数就是复核任务');
  assert.ok(
    done.events.some((event: { message: string }) => event.message.startsWith('复核分批：')),
    '时间线里能看到分批——面板与报告读的就是它',
  );
});

test('构建产物：面板新建那一刻探针真的派出去了（父代理取自那个会话的活 agent）', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  // 一副假子代理（照真契约查父代理）+ 一个 agents 服务：会话 id → 活的 agent。
  const fake = fakeSubagents(() => ({ structured: { summary: 'ok', commandsRun: [], findings: [] } }));
  const liveAgent = fakeParent();
  const agents = { get: (id: unknown) => (String(id) === 'session-abc' ? liveAgent : undefined), roots: () => [liveAgent] };
  const host2 = fakeHost({ seam: fake.seam, agents });
  host.apply(host2.ctx as never);

  const invoke = invoker(host2.registered[0]!);
  const created = await invoke('pro-tester/new', { title: '新建就开跑', sessionId: 'session-abc' });
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');
  assert.equal(created.result.value.autoDispatch.started, true);
  assert.ok(created.result.value.run.tasks.length >= PROBE_STRATEGIES.length, '默认把代码探测方向全放出去');
  for (let tick = 0; tick < 200 && fake.prompts.length < PROBE_STRATEGIES.length; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fake.prompts.length, PROBE_STRATEGIES.length, '探针要真的带着父代理出门（假缝照真契约查了 parent.options/session）');

  // 拿不到父代理的会话：一个探针都不派，也不假装成功。
  const missing = await invoke('pro-tester/new', { title: '别的会话', sessionId: 'session-other' });
  assert.equal(missing.result.value.autoDispatch.started, false);
  assert.equal(missing.result.value.run.tasks.length, 0);
});

test('构建产物：0.2.1 能派探针，切换模型后直接从面板启动全部使用最新选择', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  // 0.2.1 的真实形状：服务上没有 start，只有 startActivation。
  const specs: Record<string, any>[] = [];
  const seam = {
    list: () => ['spawn'],
    async startActivation(spec: Record<string, any>) {
      specs.push(spec);
      const label = String(spec.label ?? '');
      return {
        childId: `child-${specs.length}`,
        result: Promise.resolve({ stopReason: 'completed', structured: findingsPayload(label) }),
        dispose: async () => undefined,
      };
    },
  };
  const liveAgent = fakeParent();
  const oldModel = { provider: 'pi-bridge', model: 'glm-5.2', reasoningEffort: 'medium' };
  const selectedModel = { provider: 'codex-app-bridge', model: 'codex-app@seat:codex%2Fgpt-6.1-sol', reasoningEffort: 'high' };
  Object.assign(liveAgent.session, { requestHeader: () => ({ config: oldModel }) });
  const agents = { get: (id: unknown) => (String(id) === 'session-abc' ? liveAgent : undefined), roots: () => [liveAgent] };
  const built = fakeHost({ seam, agents, projections: { stateOf: (session: unknown, key: string) => {
    assert.equal(session, liveAgent.session);
    if (key === 'sessionListMetadata') return { blank: false };
    assert.equal(key, 'modelSelection');
    return { pending: selectedModel, lastUsed: oldModel };
  } } });
  host.apply(built.ctx as never);

  const invoke = invoker(built.registered[0]!);
  const created = await invoke('pro-tester/new', { title: '0.2.1 形状', sessionId: 'session-abc' });
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');
  assert.equal(created.result.value.autoDispatch.started, true, 'start 删了也必须能派出去：不能被判成"没有 subagents 服务"');

  for (let tick = 0; tick < 400 && specs.length < PROBE_STRATEGIES.length; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(specs.length, PROBE_STRATEGIES.length, '默认方向要全部派出去');
  assert.equal(specs[0]?.provider, 'spawn');
  assert.equal(specs[0]?.delivery, 'caller');
  assert.equal(specs[0]?.request?.parent, liveAgent);
  for (const spec of specs) assert.deepEqual(spec.request?.agentOptions, selectedModel, '所有方向都必须使用最新选择的 GPT，不需要先发一条主对话消息');

  for (let tick = 0; tick < 600; tick += 1) {
    const state = await invoke('pro-tester/state', { sessionId: 'session-abc' });
    const run = state.result.value.run;
    if (run && run.tasks.every((task: { state: string }) => task.state === 'ok') && run.findings.length === PROBE_STRATEGIES.length * 2) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const state = await invoke('pro-tester/state', { sessionId: 'session-abc' });
  const run = state.result.value.run;
  assert.ok(run.tasks.every((task: { state: string }) => task.state === 'ok'), `任务要全部落定：${run.tasks.map((task: { state: string }) => task.state).join(',')}`);
  assert.equal(run.findings.length, PROBE_STRATEGIES.length * 2, '每个探针的 2 条发现都要回收进 run');
});

test('构建产物：发现里的**测试用例代码**真能落盘跑起来（工具写发现+用例 → 面板端点跑用例 → 证据归档）', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  const repo = mkdtempSync(join(tmpdir(), 'built-case-'));
  const built = fakeHost();
  host.apply(built.ctx as never);
  const invoke = invoker(built.registered[0]!);
  const findingTool = built.toolList.find((tool) => tool.name === 'tester_finding')!;

  const created = await invoke('pro-tester/new', { title: '跑用例', sessionId: 'session-case', repo });
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');

  // 工具收下"带可执行用例的发现"（用真工具，不走替身）。
  const recorded = JSON.parse(
    String(
      await findingTool.execute(
        {
          title: '加法算错了',
          kind: 'bug',
          severity: 'major',
          area: 'math',
          cause: 'math.ts:1 的加法实现写错了',
          case: { code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('加法', () => { assert.equal(1 + 1, 2); });\n" },
        },
        { agent: { session: { id: 'session-case' } } },
      ),
    ),
  ) as { id: string; case: string };
  assert.match(recorded.case, /带了可执行用例/, '回执要说清这条发现能不能跑');

  // 面板端点把它**真跑**：exit 0 + 证据落到 run 里。请求体走共享构造函数（键名只有一份，
  // 从前这里是手写的 `id`，而端点在等 `findingId`——这条端到端就红在这上面）。
  const ran = await invoke('pro-tester/run-case', runCaseRequest('session-case', recorded.id));
  assert.equal(ran.result.ok, true, ran.result.error?.message ?? '');
  assert.equal(ran.result.value.exitCode, 0, ran.result.value.output ?? '');

  const state = await invoke('pro-tester/state', { sessionId: 'session-case' });
  const finding = state.result.value.run.findings[0];
  assert.equal(finding.case?.run?.exitCode, 0, '结论写在发现自己身上（面板据此显示"用例通过"）');
  assert.equal(state.result.value.run.evidence.some((item: { source: string }) => item.source.startsWith('case:')), true, '跑出来的输出按证据归档');
});

test('方法论能注册进 DSH 的真 skill 注册表，并且取回正文', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { SkillRegistry } = await import('@deepseek-ai/dsh-skill');
  const { SKILL_BODY } = await import('../src/pro-tester/method/skill.js');

  // 注册形状错了不会报错——症状只是"目录里没有这条 skill"，所以这里拿真注册表验一遍。
  const registry = new SkillRegistry(new Context());
  const dispose = registry.register({
    name: 'pro-tester',
    description: '把「做一个优秀的测试开发工程师」变成可执行的流程：用真实跑过的证据找架构问题、实现错误与测试缺口。',
    whenToUse: '当用户要求 review、测试、找 bug、评估质量时',
    content: SKILL_BODY,
    source: 'runtime',
  });
  const list = await registry.list({});
  const summary = list.find((skill: { name: string }) => skill.name === 'pro-tester') as { invocation: { modelInvocable: boolean } } | undefined;
  assert.ok(summary, `列表里要有 pro-tester，实际：${list.map((skill: { name: string }) => skill.name).join(', ')}`);
  assert.equal(summary.invocation.modelInvocable, true, '要让模型能自己加载');
  const loaded = await registry.get('pro-tester', {});
  assert.match(loaded?.content ?? '', /没有跑过的，不叫发现，叫怀疑/);
  dispose();
  assert.equal((await registry.list({})).some((skill: { name: string }) => skill.name === 'pro-tester'), false, 'dispose 要能摘干净');
});
