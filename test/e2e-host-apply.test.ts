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
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

async function loadBuiltHost() {
  const bundle = new URL('../lib/index.js', import.meta.url);
  if (!existsSync(bundle)) return null;
  return import(pathToFileURL(bundle.pathname).href);
}

/** 最小假宿主：工具、skill、webServer/connection 三个注册面。 */
function fakeHost() {
  const tools: string[] = [];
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
    tools: { register: (tool: { name: string }) => tools.push(tool.name) },
    // 服务用 `ctx.get` 读（注入无关的安全读法）；`webServer`/`connection` 如实测那样是**属性**。
    webServer,
    connection,
    get: (name: string) => {
      if (name === 'subagents') return { list: () => ['spawn'], start: async () => { throw new Error('not used'); } };
      if (name === 'skills') return { register: (skill: { name: string; content: string; whenToUse?: string }) => { skills.push(skill); return () => undefined; } };
      return undefined;
    },
    effect: (callback: () => unknown) => {
      const dispose = callback();
      return () => void (typeof dispose === 'function' ? dispose() : undefined);
    },
    logger: { error: () => undefined, warn: () => undefined },
  };
  return { ctx, tools, skills, routes, registered };
}

test('构建产物的宿主半能 apply：注册 skill、八个工具与面板通道', async () => {
  const host = await loadBuiltHost();
  if (!host) {
    // 没构建过就跳过这一段（而不是伪造一个通过）：源码路径已经被各层单测覆盖。
    console.warn('（跳过：还没跑 npm run build）');
    return;
  }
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

test('面板那条真 HTTP 路由走得通：新建 → 读状态 → 出报告', async () => {
  const host = await loadBuiltHost();
  if (!host) return;
  const fake = fakeHost();
  host.apply(fake.ctx as never);
  const route = fake.registered[0]!;

  /** 线上形状与 DSH 的 rpcFetchHandler 一致：POST 一个 client-request。 */
  const invoke = async (method: string, payload: unknown): Promise<{ status: number; result: { ok: boolean; value: any; error?: { message: string } } }> => {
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

  const created = await invoke('pro-tester/new', { title: '从面板开的', paths: ['x'] });
  assert.equal(created.status, 200);
  assert.equal(created.result.ok, true, created.result.error?.message ?? '');
  assert.equal(created.result.value.run.title, '从面板开的');

  const state = await invoke('pro-tester/state', {});
  assert.equal(state.result.value.run.title, '从面板开的');
  assert.equal(state.result.value.parallelism.available, true, '面板要能告诉用户"这台宿主能不能并行"');

  const report = await invoke('pro-tester/report', {});
  assert.match(report.result.value.report, /从面板开的/);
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
