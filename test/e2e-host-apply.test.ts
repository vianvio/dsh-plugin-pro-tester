/**
 * 端到端（一）：**构建产物真的能装上去**。
 *
 * 用 `lib/index.js`（不是源码）+ 一个最小假宿主，走三件在别人的机器上最容易坏的事：
 *
 * 1. 八个工具、skill、面板通道三处注册面都上齐（少一处就是"装了但什么都没有"）；
 * 2. 面板那条**真 HTTP 路由**能走通：POST `{type:'client-request'}` 一路到 store 再读回来；
 * 3. 方法论能注册进 **DSH 自己的 skill 注册表**，并按名字取回正文。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/scratch.js';
import { checkPayload, fakeParent, fakeSubagents, findingsPayload } from './helpers/subagents.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { STRATEGY_IDS } from '../src/pro-tester/domain/strategy.js';

async function loadBuiltHost() {
  const bundle = new URL('../lib/index.js', import.meta.url);
  if (!existsSync(bundle)) return null;
  return import(pathToFileURL(bundle.pathname).href);
}

/** 最小假宿主：工具、skill、webServer/connection 三个注册面（可选：agents 服务 + 一副假子代理）。 */
function fakeHost(options: { seam?: unknown; agents?: unknown } = {}) {
  const tools: string[] = [];
  /** 工具对象本身（要真调一次 `tester_plan` 时用）。 */
  const toolList: { name: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }[] = [];
  const skills: { name: string; content: string; whenToUse?: string }[] = [];
  const routes: string[] = [];
  const registered: { path?: string; handler: (request: unknown, response: unknown) => Promise<void> }[] = [];
  const webServer = {
    register: (route: { path?: string }) => {
      registered.push(route as (typeof registered)[number]);
      routes.push(String(route?.path ?? 'route'));
      return route;
    },
  };
  const connection = { requestRejection: () => undefined, rpc: { handle: () => undefined } };
  const ctx = {
    tools: { register: (tool: { name: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }) => { tools.push(tool.name); toolList.push(tool); } },
    // 服务用 `ctx.get` 读（注入无关的安全读法）；`webServer`/`connection` 如实测那样是**属性**。
    webServer,
    connection,
    get: (name: string) => {
      if (name === 'subagents') return options.seam ?? { list: () => ['spawn'], start: async () => { throw new Error('not used'); } };
      if (name === 'skills') return { register: (skill: { name: string; content: string; whenToUse?: string }) => { skills.push(skill); return () => undefined; } };
      if (name === 'agents') return options.agents;
      return undefined;
    },
    effect: (callback: () => unknown) => {
      const dispose = callback();
      return () => void (typeof dispose === 'function' ? dispose() : undefined);
    },
    logger: { error: () => undefined, warn: () => undefined },
  };
  return { ctx, tools, toolList, skills, routes, registered };
}

test('构建产物的宿主半能 apply：注册 skill、八个工具与面板通道', async (t) => {
  const host = await loadBuiltHost();
  // 没构建过就**如实记成 skipped**。这里原来是 `return`——node:test 里从测试体 return 等于**通过**，
  // 于是"跳过"会被报成绿的一条（真事故：`mv lib` 之后 4 条全绿、0 断言）。
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  const fake = fakeHost();
  host.apply(fake.ctx as never);

  assert.deepEqual(fake.tools.sort(), ['tester_dispatch', 'tester_finding', 'tester_plan', 'tester_report', 'tester_run', 'tester_status', 'tester_strategies', 'tester_targets']);
  assert.equal(fake.skills.length, 1);
  assert.equal(fake.skills[0]!.name, 'pro-tester');
  assert.match(fake.skills[0]!.content, /没有跑过的，不叫发现，叫怀疑/);
  assert.equal(typeof fake.skills[0]!.whenToUse, 'string');
  assert.ok(fake.routes.length >= 1, '面板通道要挂上一条路由（挂不上就是"面板打不开"）');
  assert.deepEqual(host.inject, ['tools', 'connection', 'webServer']);
});

test('面板那条真 HTTP 路由走得通：新建 → 读状态 → 出报告', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  const fake = fakeHost();
  host.apply(fake.ctx as never);
  const route = fake.registered[0]!;

  const invoke = await invoker(route);

  const created = await invoke('pro-tester/new', { title: '从面板开的', paths: ['x'] });
  assert.equal(created.status, 200);
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');
  assert.equal(created.result.value.run.title, '从面板开的');
  // 新建 = 开跑：这个假宿主有子代理服务但没有 agents 服务（拿不到父代理），所以派不出去——
  // 那是**如实记下来的失败**，不是新建失败：run 得留下来，原因在时间线里。
  assert.equal(created.result.value.autoDispatch.started, false);
  assert.match(created.result.value.autoDispatch.reason, /父代理/);
  assert.match(JSON.stringify(created.result.value.run.events), /自动开跑失败/);

  const state = await invoke('pro-tester/state', {});
  assert.equal(state.result.value.run.title, '从面板开的');
  assert.equal(state.result.value.parallelism.available, true, '面板要能告诉用户"这台宿主能不能并行"');

  const report = await invoke('pro-tester/report', {});
  assert.match(report.result.value.report, /从面板开的/);
});

/** 线上形状与 DSH 的 rpcFetchHandler 一致：POST 一个 client-request 到那条真路由。 */
function invoker(route: { handler: (request: unknown, response: unknown) => Promise<void> }) {
  return async (method: string, payload: unknown): Promise<{ status: number; result: { ok: boolean; value: any; error?: { message: string } } }> => {
    const body = JSON.stringify({ type: 'client-request', rpcId: 'r1', method, payload });
    const request = {
      method: 'POST',
      url: `/pro-tester/${method}`,
      headers: { 'content-type': 'application/json' },
      on(event: string, listener: (chunk?: unknown) => void) {
        if (event === 'data') listener(Buffer.from(body));
        if (event === 'end') listener();
      },
    };
    let status = 0;
    let text = '';
    const response = {
      writeHead: (code: number) => { status = code; },
      end: (chunk?: string) => { text = String(chunk ?? ''); },
    };
    await route.handler(request as never, response as never);
    const envelope = JSON.parse(text) as { result: { ok: boolean; value: any; error?: { message: string } } };
    return { status, result: envelope.result };
  };
}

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
    if (run && run.tasks.every((task: { checkOf?: string; state: string }) => task.checkOf || task.state === 'ok')) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const start = await runNow();
  const probes = start.tasks.filter((task: { checkOf?: string }) => !task.checkOf);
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
  assert.equal(done.tasks.filter((task: { checkOf?: string }) => task.checkOf).length, start.findings.length, '复核任务数 = 待检查项数（不重派）');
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
  assert.ok(created.result.value.run.tasks.length >= STRATEGY_IDS.length, '默认把方向全放出去');
  for (let tick = 0; tick < 200 && fake.prompts.length < STRATEGY_IDS.length; tick += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fake.prompts.length, STRATEGY_IDS.length, '探针要真的带着父代理出门（假缝照真契约查了 parent.options/session）');

  // 拿不到父代理的会话：一个探针都不派，也不假装成功。
  const missing = await invoke('pro-tester/new', { title: '别的会话', sessionId: 'session-other' });
  assert.equal(missing.result.value.autoDispatch.started, false);
  assert.equal(missing.result.value.run.tasks.length, 0);
});

test('构建产物：方案里的**测试用例代码**真能落盘跑起来（工具写方案 → 面板端点运行 → 证据归档）', async (t) => {
  const host = await loadBuiltHost();
  if (!host) return t.skip('还没跑 npm run build（npm test 会先构建）');
  const repo = mkdtempSync(join(tmpdir(), 'built-plan-'));
  const built = fakeHost();
  host.apply(built.ctx as never);
  const invoke = invoker(built.registered[0]!);
  const planTool = built.toolList.find((tool) => tool.name === 'tester_plan')!;

  const created = await invoke('pro-tester/new', { title: '跑方案', sessionId: 'session-plan', repo });
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');

  // 工具收下"带代码的方案"（用真工具，不走替身）。
  const planned = JSON.parse(
    String(await planTool.execute({ unit: [{ title: '加法', code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('加法', () => { assert.equal(1 + 1, 2); });\n" }] }, { agent: { session: { id: 'session-plan' } } })),
  ) as { added: { id: string }[] };
  assert.equal(planned.added.length, 1);

  // 面板端点把它**真跑**：exit 0 + 证据落到 run 里。
  const ran = await invoke('pro-tester/run-plan', { id: planned.added[0]!.id, sessionId: 'session-plan' });
  assert.equal(ran.result.ok, true, ran.result.error?.message ?? '');
  assert.equal(ran.result.value.exitCode, 0, ran.result.value.output ?? '');

  const state = await invoke('pro-tester/state', { sessionId: 'session-plan' });
  const item = state.result.value.run.plan.unit[0];
  assert.equal(item.run?.exitCode, 0, '结论写在方案自己身上（面板据此显示"通过"）');
  assert.equal(state.result.value.run.evidence.some((event: { source: string }) => event.source.startsWith('plan:')), true, '跑出来的输出按证据归档');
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
