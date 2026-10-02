/**
 * 测试工程插件：**证据纪律**与**并行分派**这两件事的回归测试。
 *
 * 这个插件最容易坏的地方不是 UI，而是那两条不变量：
 *
 *  1. 一条发现凭什么算"已验证"——必须由**证据**决定，不能由模型的声称决定。它一旦松掉，
 *     报告里就会混进猜想，而这个插件的全部价值就在这条线。
 *  2. 分派必须**真的并行**，且一个探针失败不能拖垮其它——否则"并行加速"只是话术。
 *
 * 所以这里测的是行为（跑出来的结果），不是"代码长什么样"。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'pro-tester-'));
process.env.MESH_PRO_TESTER_HOME = home;

const { evidenceLevelOf, isReproducible, scorecard, EMPTY_RUN } = await import('../src/pro-tester/model.js');
const { RunStore, createRun, pushEvent, recordFinding, FindingRefused, snapshot } = await import('../src/pro-tester/store.js');
const { dispatch, absorbChildResult, parallelism } = await import('../src/pro-tester/fanout.js');
const { renderReport, renderStatus, nextActions } = await import('../src/pro-tester/report.js');
const { handlePanelEndpoint } = await import('../src/pro-tester/router.js');
const { detailOf } = await import('../src/pro-tester/detail.js');
const { SKILL_BODY, childPrompt, CHILD_OUTPUT_SCHEMA } = await import('../src/pro-tester/method.js');

const step = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('证据等级由证据推：命令 + 输出才算跑过', () => {
  assert.equal(evidenceLevelOf({ command: 'npm test', output: 'ok' }), 'verified');
  // 只说"我跑了"、没有输出：仍然是仅静态——声称不构成证据。
  assert.equal(evidenceLevelOf({ command: 'npm test', output: '' }), 'static');
  assert.equal(evidenceLevelOf({ command: '', output: '有一行输出但没有命令' }), 'static');
  // 显式说没跑过，即使带了文本也不是已验证。
  assert.equal(evidenceLevelOf({ executed: false, command: 'x', output: 'y' }), 'static');
  assert.equal(evidenceLevelOf({}), 'static');
});

test('没有标题或根因的发现会被拒（记录不是许愿池）', () => {
  const run = createRun('拒绝测试', { paths: [] });
  assert.throws(() => recordFinding(run, { title: '', kind: 'bug', severity: 'minor', area: 'a', cause: 'c', source: 'host' }), FindingRefused);
  assert.throws(() => recordFinding(run, { title: '有标题', kind: 'bug', severity: 'minor', area: 'a', cause: '  ', source: 'host' }), FindingRefused);
  assert.equal(run.findings.length, 0);
});

test('发现只有带上跑过的证据才算已验证；重复记录只升级不降级', () => {
  const run = createRun('证据测试', { paths: [] });
  const first = recordFinding(run, {
    title: '换个模型后上下文丢了', kind: 'bug', severity: 'major', area: 'handoff', where: 'handoff.ts:120',
    cause: '切换分支里没有读 marker', source: 'host',
  }).finding;
  assert.equal(first.evidenceLevel, 'static');
  assert.equal(isReproducible(first), false);

  // 同一个位置、同一个标题：合并成一条，并把等级抬上去。
  const again = recordFinding(run, {
    title: '换个模型后上下文丢了', kind: 'bug', severity: 'major', area: 'handoff', where: 'handoff.ts:120',
    cause: '切换分支里没有读 marker', source: 'host',
    repro: ['npm test -- handoff'], observed: 'expected 1 got 0',
    evidence: { command: 'node probe.mjs', output: 'transcriptLength=0', exitCode: 1 },
  });
  assert.equal(again.duplicate, true);
  assert.equal(run.findings.length, 1);
  assert.equal(again.finding.evidenceLevel, 'verified');
  assert.equal(isReproducible(again.finding), true);
  assert.equal(run.evidence.length, 1);
  assert.equal(scorecard(run).verified, 1);

  // 再来一条没有证据的重述：**不能**把它降回 static。
  recordFinding(run, { title: '换个模型后上下文丢了', kind: 'bug', severity: 'major', area: 'handoff', where: 'handoff.ts:120', cause: '同上', source: 'host' });
  assert.equal(run.findings[0]?.evidenceLevel, 'verified');
});

test('报告把"可复现的问题"和"未验证的怀疑"分开，并带上命令与输出', () => {
  const run = createRun('报告分区', { paths: ['src'], claim: '它声称会重试' });
  recordFinding(run, {
    title: '重试次数不对', kind: 'implementation', severity: 'blocker', area: 'retry', where: 'retry.ts:42',
    cause: '循环条件写反', source: 'host', repro: ['node retry-probe.mjs'],
    evidence: { command: 'node retry-probe.mjs', output: 'attempts=1 expected=3', exitCode: 0 },
  });
  recordFinding(run, { title: '怀疑这里有竞态', kind: 'risk', severity: 'minor', area: 'lock', cause: '读代码看不到加锁', source: 'host' });
  run.plan.unit.push('retry：连续失败两步后断言第三次仍被调用');
  run.plan.e2e.push('真机跑一轮断网重连，断言回合最终完成');

  const report = renderReport(run, { generatedAt: 0 });
  const reproducibleAt = report.indexOf('## 一、可复现的问题');
  const staticAt = report.indexOf('## 二、未验证的怀疑');
  assert.ok(reproducibleAt >= 0 && staticAt > reproducibleAt, '两个分区都要在，且顺序固定');
  const firstSection = report.slice(reproducibleAt, staticAt);
  const secondSection = report.slice(staticAt);
  assert.match(firstSection, /重试次数不对/);
  assert.doesNotMatch(firstSection, /怀疑这里有竞态/);
  assert.match(secondSection, /怀疑这里有竞态/);
  assert.match(firstSection, /node retry-probe\.mjs/);
  assert.match(firstSection, /attempts=1 expected=3/);
  assert.match(report, /单测方案|单元测试/);
  assert.match(report, /## 五、证据附录/);
});

test('分派真的并行，且一个探针失败不影响其它探针', async () => {
  const run = createRun('并行测试', { paths: ['src'], repo: '/tmp/repo' });
  let inFlight = 0;
  let peak = 0;
  const started: string[] = [];
  const subagents = {
    list: () => ['spawn'],
    start: async (_provider: string, request: any) => {
      const label = String(request.label ?? '');
      started.push(label);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      const failed = label.includes('会挂的');
      const result = (async () => {
        await step(40);
        inFlight -= 1;
        if (failed) return { stopReason: 'error', diagnostic: '探针自己挂了' };
        return {
          stopReason: 'completed',
          structured: {
            summary: `${label} 跑完`,
            commandsRun: [{ command: `echo ${label}`, output: 'ok', exitCode: 0 }],
            findings: [
              {
                title: `${label}：这里少了一层判断`,
                kind: 'bug',
                severity: 'major',
                area: label,
                where: 'src/a.ts:1',
                cause: '条件写反',
                repro: [`echo ${label}`],
                evidenceIndex: 0,
              },
              // 没有 evidenceIndex 的一条：必须落成"仅静态"。
              { title: `${label}：读代码觉得有问题`, kind: 'risk', severity: 'minor', area: label, cause: '没看懂' },
            ],
          },
        };
      })();
      return { id: `${label}-id`, result, dispose: async () => undefined };
    },
  };

  const result = await dispatch(
    { run, subagents, parent: {}, signal: new AbortController().signal, persist: async () => undefined },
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

  assert.equal(result.provider, 'spawn');
  assert.equal(result.started.length, 3);
  assert.equal(peak, 3, '三个探针必须同时在飞——这才是并行');
  assert.deepEqual(started.length, 3);
  assert.equal(run.tasks.length, 3);

  const byLabel = new Map(run.tasks.map((task) => [task.label, task]));
  assert.equal(byLabel.get('A 交互')?.state, 'ok');
  assert.equal(byLabel.get('B 平台')?.state, 'ok');
  assert.equal(byLabel.get('C 会挂的')?.state, 'failed');
  assert.match(byLabel.get('C 会挂的')?.error ?? '', /探针自己挂了/);

  // 两个成功的探针各带回一条已验证 + 一条仅静态。
  assert.equal(run.tasks.filter((task) => task.state === 'ok').every((task) => task.findingIds.length === 2), true);
  const verified = run.findings.filter((finding) => finding.evidenceLevel === 'verified');
  const staticOnes = run.findings.filter((finding) => finding.evidenceLevel === 'static');
  assert.equal(verified.length, 2);
  assert.equal(staticOnes.length, 2);
  assert.equal(run.evidence.length, 2, '每条 commandsRun 归档一条证据');

  // 每条发现都指明了来源任务——面板要靠它把"哪条发现是谁跑出来的"连起来。
  for (const finding of verified) {
    const owner = run.tasks.find((task) => task.id === finding.source);
    assert.ok(owner, '发现必须能回溯到探针');
  }
  // 事件流里有分派与每个任务的收尾。
  assert.ok(run.events.some((event) => event.phase === 'dispatch' && /并行分派 3 个探针/.test(event.message)));
  assert.equal(run.events.filter((event) => event.phase === 'verify').length, 3);
  assert.equal(result.settled.length, 3);
});

test('并发度被尊重：一次只放 concurrency 个探针出去', async () => {
  const run = createRun('并发上限', { paths: [] });
  let inFlight = 0;
  let peak = 0;
  const subagents = {
    list: () => ['spawn'],
    start: async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      return {
        id: 'x',
        result: (async () => {
          await step(20);
          inFlight -= 1;
          return { stopReason: 'completed', structured: { summary: 'ok', commandsRun: [], findings: [] } };
        })(),
        dispose: async () => undefined,
      };
    },
  };
  await dispatch(
    { run, subagents, parent: {}, signal: new AbortController().signal, persist: async () => undefined },
    { tasks: Array.from({ length: 5 }, (_, index) => ({ label: `T${index}`, area: 'a', prompt: 'p' })), concurrency: 2, wait: true },
  );
  assert.equal(peak, 2);
  assert.equal(run.tasks.length, 5);
  assert.equal(run.tasks.every((task) => task.state === 'ok'), true);
});

test('宿主没有 subagents 服务时明说不能并行，不假装', async () => {
  const run = createRun('无并行', { paths: [] });
  const result = await dispatch(
    { run, subagents: undefined, parent: {}, signal: new AbortController().signal, persist: async () => undefined },
    { tasks: [{ label: 'X', area: 'a', prompt: 'p' }] },
  );
  assert.equal(result.started.length, 0);
  assert.match(result.unavailable ?? '', /subagents/);
  assert.equal(run.tasks.length, 0);
  assert.equal(parallelism(undefined).available, false);
  assert.equal(parallelism({ list: () => ['spawn'], start: async () => { throw new Error('unused'); } }).available, true);
});

test('子代理的发现按来源归到它自己的任务上，detail 能展开', () => {
  const run = createRun('来源归属', { paths: [] });
  const task = { id: 't_1', label: 'A', area: 'a', prompt: '', state: 'running' as const, provider: 'spawn', startedAt: 0, findingIds: [], evidenceIds: [], commandsRun: 0 };
  run.tasks.push(task);
  const absorbed = absorbChildResult(run, task, {
    summary: 'A 的结论',
    commandsRun: [{ command: 'pwd', output: '/tmp' }],
    findings: [{ title: 'A：缺一层', kind: 'architecture', severity: 'major', area: 'a', cause: '分层错了', evidenceIndex: 0 }],
  });
  assert.equal(absorbed.findingIds.length, 1);
  const finding = run.findings[0];
  assert.ok(finding);
  const detail = detailOf(run, finding.id) as { finding: typeof finding; supporting: unknown[] };
  assert.equal(detail.finding.id, finding.id);
  assert.equal(detail.supporting.length, 1, '支撑证据 = 有命令且有输出的那条');
  const taskDetail = detailOf(run, 't_1') as { findings: unknown[]; evidence: unknown[] };
  assert.equal(taskDetail.findings.length, 1);
  assert.equal(taskDetail.evidence.length, 1);
});

test('run 落盘后能读回来；坏文件不炸（面板打开时不该因为一个坏文件整页报错）', async () => {
  const store = new RunStore(join(home, 'run.json'));
  const run = createRun('落盘', { paths: ['src'] });
  pushEvent(run, 'scout', '开始');
  store.set(run);
  await store.persist();

  const reloaded = new RunStore(join(home, 'run.json'));
  const loaded = await reloaded.load();
  assert.equal(loaded?.title, '落盘');
  assert.equal(loaded?.scope.paths[0], 'src');

  const corrupt = new RunStore(join(home, 'corrupt.json'));
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(home, 'corrupt.json'), '{ not json');
  assert.equal(await corrupt.load(), null);
});

test('状态与下一步：把方法论变成可执行建议', () => {
  const run = createRun('下一步', { paths: [] });
  const empty = JSON.parse(renderStatus(run));
  assert.deepEqual(empty.tasks, []);
  assert.ok(empty.next.some((line: string) => /tester_dispatch/.test(line)));
  assert.equal(renderStatus(null).includes('还没有 run'), true);

  recordFinding(run, { title: '仅静态的一条', kind: 'risk', severity: 'minor', area: 'a', cause: '没跑', source: 'host' });
  assert.ok(nextActions(run).some((line) => /仅静态/.test(line)));
  assert.equal(scorecard(run).verifiedShare, 0);
  assert.equal(scorecard(run).static, 1);
  assert.equal(snapshot(run)?.findings.length, 1);
});

test('面板端点：读状态、新建、出报告、清空，且都只回数据', async () => {
  const path = join(home, 'panel.json');
  const store = new RunStore(path);
  const deps = { store, subagents: { list: () => ['spawn'], start: async () => { throw new Error('x'); } }, log: () => undefined };

  const empty = await handlePanelEndpoint('pro-tester/state', {}, deps);
  assert.equal(empty.ok, true);
  assert.equal((empty.value as any).run, null);
  assert.equal((empty.value as any).parallelism.available, true);

  const created = await handlePanelEndpoint('pro-tester/new', { title: '面板开的', paths: ['x'] }, deps);
  assert.equal((created.value as any).run.title, '面板开的');

  recordFinding(store.current()!, {
    title: '面板里能看到的问题', kind: 'bug', severity: 'major', area: 'x', cause: 'c', source: 'host',
    evidence: { command: 'echo hi', output: 'hi' },
  });
  await store.persist();

  const report = await handlePanelEndpoint('pro-tester/report', {}, deps);
  assert.match((report.value as any).report, /面板里能看到的问题/);
  assert.match((report.value as any).report, /echo hi/);

  const detail = await handlePanelEndpoint('pro-tester/detail', { id: store.current()!.findings[0]!.id }, deps);
  assert.equal((detail.value as any).finding.id, store.current()!.findings[0]!.id);

  assert.equal((await handlePanelEndpoint('pro-tester/clear', {}, deps)).ok, true);
  assert.equal(store.current(), null);

  const unknown = await handlePanelEndpoint('pro-tester/nope', {}, deps);
  assert.equal(unknown.ok, false);
});

test('方法论一份源：skill 正文与子代理提示词带着同一套纪律', () => {
  assert.match(SKILL_BODY, /没有跑过的，不叫发现，叫怀疑/);
  assert.match(SKILL_BODY, /抽象分层/);
  assert.match(SKILL_BODY, /tester_dispatch/);
  assert.match(SKILL_BODY, /未验证的怀疑/);

  const prompt = childPrompt({ runTitle: 'T', scope: 'src', taskLabel: 'L', taskArea: 'A', taskPrompt: '去跑', repo: '/r' });
  assert.match(prompt, /没有跑过的，不叫发现，叫怀疑/, '子代理必须带着纪律出生');
  assert.match(prompt, /commandsRun/);
  assert.match(prompt, /evidenceIndex/);
  assert.equal((CHILD_OUTPUT_SCHEMA as any).required.includes('findings'), true);
  // 子代理是全新会话，不可能自己去加载 skill——纪律必须在提示词里。
  assert.match(prompt, /去跑/);
});

test('空 run 的判定：没有发现时不算低分，报告里也会说出来', () => {
  const run = createRun('空', { paths: [] });
  assert.equal(scorecard(run).verifiedShare, 1);
  const report = renderReport(run);
  assert.match(report, /没有记录任何发现/);
  assert.equal(EMPTY_RUN('id', 't', { paths: [] }).findings.length, 0);
});

/**
 * 装上去到底能不能加载——这一条单独立着，因为它是这个仓库被咬过最多次的地方
 * （会议助手拆包时漏了 `tools` 这一条 inject，别人的机器上就是"装了但工具没上"）。
 *
 * 这里用**构建产物**（`lib/index.js`）而不是源码，并且喂一个最小的假宿主：工具、skill、
 * 面板通道三个注册面各断言一次。产物在、但注册面少一个，就会在这里红。
 */
test('构建产物的宿主半能 apply：注册 skill、七个工具与面板通道', async () => {
  const { pathToFileURL } = await import('node:url');
  const { existsSync } = await import('node:fs');
  const bundle = new URL('../lib/index.js', import.meta.url);
  if (!existsSync(bundle)) {
    // 没构建过就跳过这一段（而不是伪造一个通过）：源码路径已经被上面那些用例覆盖。
    console.warn('（跳过：还没跑 npm run build）');
    return;
  }
  const host = await import(pathToFileURL(bundle.pathname).href);

  const tools: string[] = [];
  const skills: any[] = [];
  const routes: string[] = [];
  const registered: any[] = [];
  const webServer = { register: (route: any) => { registered.push(route); routes.push(String(route?.path ?? 'route')); return route; } };
  const connection = { requestRejection: () => undefined, rpc: { handle: () => undefined } };
  const ctx = {
    tools: { register: (tool: any) => tools.push(tool.name) },
    // 服务用 `ctx.get` 读（注入无关的安全读法）；`webServer`/`connection` 如实测那样是**属性**。
    webServer,
    connection,
    get: (name: string) => {
      if (name === 'subagents') return { list: () => ['spawn'], start: async () => { throw new Error('not used'); } };
      if (name === 'skills') return { register: (skill: any) => { skills.push(skill); return () => undefined; } };
      return undefined;
    },
    effect: (callback: any) => {
      const dispose = callback();
      return () => void (typeof dispose === 'function' ? dispose() : undefined);
    },
    logger: { error: () => undefined, warn: () => undefined },
  };

  host.apply(ctx as never);

  assert.deepEqual(tools.sort(), ['tester_dispatch', 'tester_finding', 'tester_plan', 'tester_report', 'tester_run', 'tester_status', 'tester_targets']);
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, 'pro-tester');
  assert.match(skills[0].content, /没有跑过的，不叫发现，叫怀疑/);
  assert.equal(typeof skills[0].whenToUse, 'string');
  assert.ok(routes.length >= 1, '面板通道要挂上一条路由（挂不上就是"面板打不开"）');
  assert.deepEqual(host.inject, ['tools', 'connection', 'webServer']);

  /**
   * 真把面板那条路走一遍：DSH 的客户端就是 POST 一个 `{type:'client-request', rpcId, method, payload}`
   * 到这个前缀路由上。这里用最小的假 req/res 驱动**刚注册的那个 handler**，一路走到 store——
   * 这是"面板打得开、读得到数据"最接近真机的证据（比只断言"注册函数被调用过"强得多）。
   */
  const route = registered[0]!;
  const invoke = async (method: string, payload: unknown): Promise<any> => {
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
    await route.handler(request, response);
    // 线上形状与 DSH 的 rpcFetchHandler 一致：`{type:'server-response', rpcId, result:{ok, value}}`。
    // 客户端那一侧的 `call` 只关心 `result`——`!result.ok` 就抛，否则返回 `result.value`。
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

/**
 * skill 的注册形状要对得上**真注册表**。
 *
 * 这一条单独立着，因为注册形状错了不会报错——DSH 的 `SkillRegistry.register()` 只在名字不合规时抛，
 * 少一个字段就是"目录里没有这条 skill"，而症状只是"模型不知道有这个流程"。所以这里直接拿
 * DSH 自己的注册表验一遍：注册 → 列表里看得见 → 能按名字取回正文 → dispose 之后消失。
 */
test('方法论能注册进 DSH 的真 skill 注册表，并且取回正文', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { SkillRegistry } = await import('@deepseek-ai/dsh-skill');
  const registry = new SkillRegistry(new Context());
  const dispose = registry.register({
    name: 'pro-tester',
    description: '把「做一个优秀的测试开发工程师」变成可执行的流程：用真实跑过的证据找架构问题、实现错误与测试缺口。',
    whenToUse: '当用户要求 review、测试、找 bug、评估质量时',
    content: SKILL_BODY,
    source: 'runtime',
  });
  const list = await registry.list({});
  const summary = list.find((skill: any) => skill.name === 'pro-tester');
  assert.ok(summary, `列表里要有 pro-tester，实际：${list.map((skill: any) => skill.name).join(', ')}`);
  assert.equal(summary.invocation.modelInvocable, true, '要让模型能自己加载');
  const loaded = await registry.get('pro-tester', {});
  assert.match(loaded?.content ?? '', /没有跑过的，不叫发现，叫怀疑/);
  dispose();
  assert.equal((await registry.list({})).some((skill: any) => skill.name === 'pro-tester'), false, 'dispose 要能摘干净');
});

/**
 * 面板本体渲染一遍：空状态与"有 run"两种。
 *
 * 面板是这次交付里唯一没法在无头环境里点一遍的东西，但**渲染崩掉**是最常见的那类故障
 * （`run.findings` 上是 undefined 之类），而它一崩就是整根侧栏空白。所以这里直接渲染成静态
 * 标记：空状态的引导文案、发现卡片的证据等级、探针进度都要真的出现在 HTML 里。
 */
test('右侧面板能渲染：空状态与有 run 的状态都画得出来', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ProTesterPanel } = await import('../src/panel.js');

  const emptyHtml = renderToStaticMarkup(
    React.createElement(ProTesterPanel, {
      call: async () => ({ run: null, parallelism: { available: false, providers: [], reason: '宿主没有 subagents 服务' } }),
    }),
  );
  assert.match(emptyHtml, /测试工程/);
  assert.match(emptyHtml, /还没有测试/);
  // **两种入口**都要在空状态上看得见，且默认是"按提交记录"那条。
  assert.match(emptyHtml, /按提交记录/);
  assert.match(emptyHtml, /按描述/);
  assert.match(emptyHtml, /先勾一项/);

  const state: any = {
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
          id: 'f1', title: '切换后没有附交接块', kind: 'bug', severity: 'blocker', area: 'handoff', where: 'handoff.ts:120',
          evidenceLevel: 'verified', repro: ['node probe.mjs'], expected: '附上', observed: '没附', cause: '判断写反', fix: '改成 !switched', test: '单测断言首轮带交接块',
          evidenceIds: ['e1'], source: 't1', at: 1,
        },
        { id: 'f2', title: '怀疑这里没加锁', kind: 'risk', severity: 'minor', area: 'lock', evidenceLevel: 'static', repro: [], cause: '读代码看不到', evidenceIds: [], source: 'host', at: 2 },
      ],
      evidence: [{ id: 'e1', command: 'node probe.mjs', output: 'handoffAttached=false', exitCode: 0, source: 't1', at: 1 }],
      plan: { unit: ['断言首轮带交接块'], e2e: ['真机切一次模型'] },
      events: [{ at: 1, phase: 'dispatch', message: '并行分派 2 个探针' }],
    },
    parallelism: { available: true, providers: ['spawn'] },
  };
  const html = renderToStaticMarkup(React.createElement(ProTesterPanel, { call: async () => state, state }));
  assert.match(html, /换模型的上下文交接/);
  assert.match(html, /已验证 1/);
  assert.match(html, /仅静态 1/);
  assert.match(html, /交接链路/);
  assert.match(html, /探针自己挂了/);
  assert.match(html, /并行可用/);
});

/**
 * 第二种入口：**按提交记录**。
 *
 * 这一段的证据全是真跑出来的：在临时目录里 `git init`、真提交、真改文件，然后看扫描器与展开器
 * 说出来的话——"未提交 2 个文件""分支 X 相对 main 3 个提交"这类数字，正是这次测试的凭据，
 * 它们错一个，探针就会去测错的东西。
 */
test('扫仓库：未提交改动、分支、历史提交都列得出来', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'gt-repo-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', '第一次提交');
  // 一条分支，落后/领先各一次提交
  git('checkout', '-q', '-b', 'feature/x');
  writeFileSync(join(root, 'b.txt'), 'two\n');
  git('add', '.');
  git('commit', '-q', '-m', '分支上的提交');
  // 未提交：改一处 + 加一个未跟踪文件
  writeFileSync(join(root, 'a.txt'), 'one-changed\n');
  writeFileSync(join(root, 'untracked.txt'), 'new\n');

  const { scanRepo } = await import('../src/pro-tester/git.js');
  const scan = await scanRepo(root);
  assert.equal(scan.error, undefined);
  assert.equal(scan.branch, 'feature/x');
  assert.equal(scan.uncommitted?.files, 2, '一处改动 + 一个未跟踪文件');
  assert.equal(scan.uncommitted?.untracked, 1);
  assert.equal(scan.uncommitted?.unstaged, 1);
  assert.equal(scan.branches.length, 2);
  assert.equal(scan.branches.find((branch: any) => branch.name === 'feature/x')?.current, true);
  assert.deepEqual(scan.commits.map((commit: any) => commit.subject), ['分支上的提交', '第一次提交']);

  // 展开三种选择，看范围是不是"具体的提交与文件"
  const { expandTarget, expandTargets, describeTargets } = await import('../src/pro-tester/targets.js');
  const scanResult = { cwd: root, repos: [scan], skipped: 0 };
  const uncommitted = await expandTarget({ repo: root, kind: 'uncommitted' }, scanResult);
  assert.equal(uncommitted.error, undefined);
  assert.match(uncommitted.label, /未提交改动（2 个文件）/);
  assert.deepEqual(uncommitted.files.sort(), ['a.txt', 'untracked.txt']);

  const commit = await expandTarget({ repo: root, kind: 'commit', ref: scan.commits[0]!.sha }, scanResult);
  assert.equal(commit.commits.length, 1);
  assert.deepEqual(commit.files, ['b.txt']);
  assert.match(commit.label, /分支上的提交/);

  const branch = await expandTargets([{ repo: root, kind: 'branch', ref: 'feature/x' }], scanResult);
  assert.equal(branch[0]?.base, 'main');
  assert.equal(branch[0]?.commits.length, 1, '相对 main 只有一条提交');
  assert.deepEqual(branch[0]?.files, ['b.txt']);

  const described = describeTargets(branch);
  assert.match(described, /仓库/);
  assert.match(described, /基线：main/);
  assert.match(described, /b\.txt/);

  // 展开失败的如实说（不存在的分支）
  const missing = await expandTarget({ repo: root, kind: 'branch', ref: 'nope' }, scanResult);
  assert.ok(missing.error, '不存在的分支必须留一条 error，而不是编一个空范围');
  assert.match(describeTargets([missing]), /展开失败/);
});

test('空仓库与不是仓库的目录：不炸，如实说', async () => {
  const { execFileSync } = await import('node:child_process');
  const { scanRepo, scanRepos, repoRootOf } = await import('../src/pro-tester/git.js');
  const empty = mkdtempSync(join(tmpdir(), 'gt-empty-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: empty, stdio: 'pipe' });
  const scanned = await scanRepo(empty);
  assert.deepEqual(scanned.commits, [], '还没有提交不是错误');
  assert.equal(scanned.error, undefined, '空仓库不该被当成失败');

  const plain = mkdtempSync(join(tmpdir(), 'gt-plain-'));
  assert.equal(await repoRootOf(plain), null, '不是仓库 → null');
  const result = await scanRepos({ cwd: plain });
  assert.deepEqual(result.repos, []);
  assert.equal(result.skipped, 0);
});

test('两种入口：选了提交记录走 git，否则走描述（描述为空 = 模型自行判断）', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'gt-mode-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  writeFileSync(join(root, 'x.txt'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', '只有一次提交');

  const { RunStore } = await import('../src/pro-tester/store.js');
  const store = new RunStore(join(home, 'mode.json'));
  const deps = { store, subagents: undefined, log: () => undefined };

  const gitRun = await handlePanelEndpoint('pro-tester/new', { mode: 'git', cwd: root, targets: [{ repo: root, kind: 'commit', ref: 'HEAD' }] }, deps);
  const created = (gitRun.value as any).run;
  assert.equal(created.scope.mode, 'git');
  assert.equal(created.scope.targets.length, 1);
  assert.deepEqual(created.scope.targets[0].files, ['x.txt'], '范围要展开到具体文件');
  assert.match(created.title, /提交记录/);

  await handlePanelEndpoint('pro-tester/clear', {}, deps);
  const describeRun = await handlePanelEndpoint('pro-tester/new', { mode: 'describe', description: '换座席时的上下文交接' }, deps);
  const described = (describeRun.value as any).run;
  assert.equal(described.scope.mode, 'describe');
  assert.equal(described.scope.targets.length, 0);
  assert.equal(described.title, '换座席时的上下文交接');

  await handlePanelEndpoint('pro-tester/clear', {}, deps);
  const emptyRun = await handlePanelEndpoint('pro-tester/new', { mode: 'describe', description: '' }, deps);
  const judged = (emptyRun.value as any).run;
  assert.equal(judged.scope.mode, 'describe');
  assert.equal(judged.scope.claim, undefined, '没描述就没有"要验证的声称"');
  assert.match(JSON.stringify(judged.events), /模型自行判断/);

  // 仓库扫描端点：面板那一栏的数据来源
  const scanReply = await handlePanelEndpoint('pro-tester/repos', { cwd: root }, deps);
  assert.equal((scanReply.value as any).repos.length, 1);
  assert.equal((scanReply.value as any).repos[0].name, root.split('/').pop());
});

test('选中提交记录时，探针拿到的提示词里带着那个范围', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'gt-prompt-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  writeFileSync(join(root, 'scope.txt'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', '被选中的那次提交');

  const { scanRepos } = await import('../src/pro-tester/git.js');
  const { expandTargets } = await import('../src/pro-tester/targets.js');
  const run = createRun('范围传递', { paths: [], mode: 'git' });
  const scan = await scanRepos({ cwd: root });
  run.scope.targets = await expandTargets([{ repo: root, kind: 'commit', ref: 'HEAD' }], scan);

  let seen = '';
  const subagents = {
    list: () => ['spawn'],
    start: async (_provider: string, request: any) => {
      seen = String(request.prompt?.[0]?.text ?? '');
      return { id: 'c1', result: Promise.resolve({ stopReason: 'completed', structured: { summary: 'ok', commandsRun: [], findings: [] } }), dispose: async () => undefined };
    },
  };
  await dispatch({ run, subagents, parent: {}, signal: new AbortController().signal, persist: async () => undefined }, { tasks: [{ label: 'A', area: 'a', prompt: '去跑' }], wait: true });
  assert.match(seen, /被选中的那次提交/, '范围必须进到子代理的提示词里，否则它会自己另挑一处测');
  assert.match(seen, /scope\.txt/);
});

/**
 * 面板的"按提交记录"那一栏：多个仓库**分开列**，每个仓库下面三组（未提交 / 分支 / 历史提交）。
 *
 * 这一段用静态渲染，但喂的是真扫描器的输出形状（真仓库扫一遍拿到的结构），所以"树"的层级与
 * 文案都对得上真机——列表结构错位（比如把提交挂到别的仓库下面）在这里就会看出来。
 */
test('面板把多个仓库分开列，各自带未提交/分支/历史提交三组', async () => {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ProTesterPanel } = await import('../src/panel.js');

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
    React.createElement(ProTesterPanel, {
      state,
      cwd: '/work',
      // 面板挂载时会去拉仓库列表；静态渲染不跑 effect，所以直接把它喂进去（与 `state` 同一个用法）。
      repos: [repo('alpha'), repo('beta', { uncommitted: null, error: 'git status 失败：permission denied' })],
      call: async () => state,
    }),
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
