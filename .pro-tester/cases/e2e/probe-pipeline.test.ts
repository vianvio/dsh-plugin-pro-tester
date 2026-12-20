// @purpose 端到端场景 sc_probe 与 sc_mx0ik7p1_3：新建测试 → 事实采集 → 并行派探针/常驻复用与 TTL/上限淘汰 → 停止与卸载统一中止并 drain → 结构化回收与落盘报告
// @scenario sc_mx0ik7p1_3
// @scenario sc_probe
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/probe-pipeline.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import '../../../test/helpers/scratch.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { panelDeps } from '../../../test/helpers/panel-deps.js';
import { dispatchDeps } from '../../../test/helpers/dispatch-deps.js';
import { dispatch } from '../../../src/pro-tester/dispatch/pool.js';
import { createRun } from '../../../src/pro-tester/persistence/mutations.js';
import { fakeParent, fakeSubagents, findingsPayload } from '../../../test/helpers/subagents.js';
import { makeRepo } from '../../../test/helpers/git-repo.js';
import { collectFacts } from '../../../src/pro-tester/analysis/collect.js';
import { strategyById } from '../../../src/pro-tester/analysis/registry.js';
import { PROBE_STRATEGIES } from '../../../src/pro-tester/domain/strategy.js';
import { deliverReport } from '../../../src/pro-tester/dispatch/deliver-report.js';
import { cancelVerifyJob, registerVerifyJob, verifyJobFor, type VerifyJob } from '../../../src/pro-tester/dispatch/verify-jobs.js';
import { reuseSeam, stopAllSessions, stopEverything } from '../../../src/pro-tester/host/panel-wiring.js';
import { keepChild, keptChildren, REUSE_MAX, REUSE_TTL_MS, takeKept } from '../../../src/pro-tester/host/reuse.js';
import { liveChildren, signalFor, stopSession, trackChild } from '../../../src/pro-tester/host/run-control.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';

test('sc_probe：按提交记录新建 → 事实采集 → 探针回收 → 报告落盘全链路', async () => {
  const repo = makeRepo();
  mkdirSync(join(repo.root, 'src'), { recursive: true });
  repo.write('src/service.ts', 'export function calc(x: number) { return x + 1; }\n');
  repo.commit('feat: add calc service');
  repo.write('src/service.ts', 'export function calc(x: number) { return x + 2; }\n');

  let seq = 0;
  const fake = fakeSubagents(() => ({ structured: findingsPayload(`行为探针-${++seq}`) }));
  const deps = panelDeps('e2e-sc-probe');
  deps.subagents = fake.seam;
  deps.cwd = repo.root;

  const created = await handlePanelEndpoint(
    'pro-tester/new',
    { mode: 'git', targets: [{ repo: repo.root, kind: 'uncommitted' }], strategies: ['behavior', 'architecture'], cwd: repo.root },
    deps,
  );
  assert.equal(created.ok, true, created.error?.message ?? '');
  const runId = (created.value as { run: { id: string } }).run.id;

  // 等待两个方向探针落定
  for (let i = 0; i < 60; i++) {
    const cur = deps.store.current();
    if (cur && cur.tasks.length === 2 && cur.tasks.every((t) => t.state === 'ok')) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const run = deps.store.current()!;
  assert.equal(run.id, runId);
  assert.equal(run.tasks.length, 2);
  assert.ok(run.tasks.every((t) => t.state === 'ok'), '两个方向探针均应收敛为 ok');
  assert.ok(run.findings.length >= 2, '探针交回的结构化发现应写入 run');
  assert.ok(run.evidence.some((e) => e.source.startsWith('facts:')), '客观事实须作为证据归档');

  // 报告真实落盘到 <repo>/.pro-tester/reports/<runId>.md
  const delivered = await deliverReport({ store: deps.store, file: reportFileIo, cwd: repo.root, advancePhase: true });
  const reportFile = deps.store.current()!.reportPath!;
  assert.ok(delivered.bytes > 0);
  assert.equal(existsSync(reportFile), true);
  assert.match(readFileSync(reportFile, 'utf8'), /行为探针/);
});

test('sc_probe：全策略事实采集器真实扫描小型多语言仓库无崩溃', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-facts-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'mini', version: '1.0.0', main: 'src/app.ts' }));
  writeFileSync(join(dir, 'src/app.ts'), 'export const run = (a: number) => a * 2;\n');
  writeFileSync(join(dir, 'src/dup.ts'), 'export const run = (a: number) => a * 2;\n');
  writeFileSync(join(dir, 'test/app.test.ts'), "import assert from 'node:assert/strict';\nimport { run } from '../src/app.js';\ntest('run', () => { assert.equal(run(2), 4); });\n");

  let totalFacts = 0;
  for (const id of ['architecture', 'duplication', 'test-gap', 'logging', 'performance', 'security', 'contract', 'lifecycle', 'deletable', 'pattern'] as const) {
    const spec = strategyById(id);
    assert.ok(spec);
    const out = await collectFacts(spec, [{ root: dir, repoRoot: dir, files: [] }]);
    totalFacts += out.facts.length;
  }
  assert.ok(totalFacts >= 10, `应采集至少 10 条客观事实，实际 ${totalFacts}`);
  assert.ok(PROBE_STRATEGIES.length >= 11);
});

test('sc_probe：无可用子代理时如实报错且保留 run，支持诊断端点查看日志', async () => {
  const deps = {
    ...panelDeps('e2e-sc-probe-nosub'),
    subagents: undefined,
    diagnostics: { report: () => '# 测试专家 诊断报告\nok\n', adopt: () => undefined, consumerId: () => 'c-test' },
  };
  const created = await handlePanelEndpoint('pro-tester/new', { mode: 'describe', description: '验证降级', cwd: deps.cwd }, deps);
  assert.equal(created.ok, true);
  const val = created.value as { autoDispatch?: { started: boolean; reason?: string } };
  assert.equal(val.autoDispatch?.started, false);
  const diag = await handlePanelEndpoint('pro-tester/diagnostics', {}, deps);
  assert.equal(diag.ok, true);
  assert.match((diag.value as { report: string }).report, /诊断报告/);
});

test('sc_mx0ik7p1_3：开启 reuseChildren 经面板派发复用常驻子代理，停止与失败淘汰真实 drain 并取消复核轮次', async (t) => {
  const prevReuse = process.env.DSH_PRO_TESTER_REUSE_CHILDREN;
  process.env.DSH_PRO_TESTER_REUSE_CHILDREN = '1';
  const sessionId = `e2e-reuse-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const repo = makeRepo();
  t.after(() => rmSync(repo.root, { recursive: true, force: true }));
  mkdirSync(join(repo.root, 'src'), { recursive: true });
  repo.write('src/dup.ts', 'export const dup = (x: number) => x + 1;\n');
  repo.commit('feat: add dup');
  repo.write('src/dup.ts', 'export const dup = (x: number) => x + 2;\n');

  const activations: { childId: string; text: string }[] = [];
  const prompts: { childSessionId: string; text: string }[] = [];
  const drained: string[][] = [];
  let promptBehavior: 'ok' | 'fail' = 'ok';
  let seq = 0;
  let runId = '';

  const writeDraftFromText = (text: string, label: string): void => {
    const match = /写到这个文件\*\*：`(\.pro-tester\/results\/[^`\s]+\.json)`/.exec(text);
    assert.ok(match?.[1], `常驻提示词或追问必须给出交付文件路径：${text.slice(-240)}`);
    const full = join(repo.root, match[1]);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, JSON.stringify(findingsPayload(label)), 'utf8');
    const future = new Date(Date.now() + 200);
    utimesSync(full, future, future);
  };

  const service = {
    list: () => ['spawn'],
    start: async () => {
      throw new Error('开启 reuseChildren 且 startActivation 可用时不应退回一次性 start');
    },
    startActivation: async (spec: { prompt?: { text?: string }[]; request?: { prompt?: { text?: string }[] } }) => {
      const childId = `resident-${++seq}`;
      const text = String((spec.prompt ?? spec.request?.prompt)?.[0]?.text ?? '');
      activations.push({ childId, text });
      writeDraftFromText(text, `常驻探针-${seq}`);
      return { childId, dispose: async () => undefined, result: Promise.resolve({}) };
    },
    prompt: async (req: { childSessionId: string; content: { text?: string }[] }) => {
      const text = String(req.content[0]?.text ?? '');
      prompts.push({ childSessionId: req.childSessionId, text });
      if (promptBehavior === 'fail') return { ok: false, error: { message: 'resident gone' } };
      writeDraftFromText(text, `续话增量-${prompts.length}`);
      return { ok: true };
    },
    drainChildren: async (_parent: unknown, ids: string[]) => {
      drained.push([...ids]);
    },
  };

  t.after(async () => {
    if (prevReuse === undefined) delete process.env.DSH_PRO_TESTER_REUSE_CHILDREN;
    else process.env.DSH_PRO_TESTER_REUSE_CHILDREN = prevReuse;
    if (runId) cancelVerifyJob(runId);
    await stopEverything(service, sessionId, stopSession);
  });

  const parent = fakeParent();
  const base = panelDeps(`e2e-reuse-${sessionId}`);
  const reuse = reuseSeam({ service, sessionId, signalFor });
  assert.equal(reuse.enabled, true);

  const deps = {
    ...base,
    subagents: service as never,
    resolveParent: () => parent,
    cwd: repo.root,
    signalFor,
    trackChild,
    reuse,
    stopSession: (id?: string) => stopEverything(service, id, stopSession),
  };

  const waitTasks = async (expectedCount: number) => {
    for (let i = 0; i < 80; i += 1) {
      const cur = base.store.current();
      if (cur && cur.tasks.length === expectedCount && cur.tasks.every((task) => task.state === 'ok')) return cur;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return base.store.current()!;
  };

  // 1) 首轮派发：启动常驻子代理并入名册
  const created = await handlePanelEndpoint(
    'pro-tester/new',
    { mode: 'git', targets: [{ repo: repo.root, kind: 'uncommitted' }], strategies: ['duplication'], sessionId, cwd: repo.root },
    deps as never,
  );
  assert.equal(created.ok, true, created.error?.message ?? '');
  runId = (created.value as { run: { id: string } }).run.id;
  const afterFirst = await waitTasks(1);
  assert.equal(afterFirst.tasks[0]!.state, 'ok');
  assert.equal(afterFirst.tasks[0]!.childId, 'resident-1');
  assert.equal(activations.length, 1);
  assert.equal(prompts.length, 0);
  assert.deepEqual(keptChildren(sessionId).map((item) => item.childId), ['resident-1']);

  // 2) 同方向重跑：命中名册，走 prompt 追问并带前回发现与 delta，不再 startActivation
  const rerun = await handlePanelEndpoint(
    'pro-tester/dispatch',
    { strategies: ['duplication'], sessionId, cwd: repo.root },
    deps as never,
  );
  assert.equal(rerun.ok, true, rerun.error?.message ?? '');
  const afterSecond = await waitTasks(2);
  assert.equal(afterSecond.tasks[1]!.state, 'ok');
  assert.equal(afterSecond.tasks[1]!.childId, 'resident-1');
  assert.equal(activations.length, 1, '同方向重跑必须复用原有常驻子代理');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0]!.childSessionId, 'resident-1');
  assert.match(prompts[0]!.text, /继续这条线/);
  assert.match(prompts[0]!.text, /自你上次分析以来变了什么/);
  assert.match(prompts[0]!.text, /常驻探针-1/);
  assert.ok(afterSecond.events.some((event) => event.message.includes('复用了上次的子代理')));

  // 3) 停止：一次性句柄 + 常驻名册 + 活跃复核槽位同步清理，且更换新 signal
  const oneShotDispose = t.mock.fn(async () => undefined);
  trackChild(sessionId, { dispose: oneShotDispose });
  const job: VerifyJob = { registeredAt: Date.now(), launched: 1, lastDispatchAt: Date.now(), attempted: new Set() };
  registerVerifyJob(runId, job);
  const oldSignal = signalFor(sessionId);

  const stopped = await handlePanelEndpoint('pro-tester/stop', { sessionId }, deps as never);
  assert.equal(stopped.ok, true, stopped.error?.message ?? '');
  assert.deepEqual(stopped.value, { stopped: 0, children: 2, errors: [] });
  assert.equal(oldSignal.aborted, true);
  assert.equal(signalFor(sessionId).aborted, false);
  assert.equal(oneShotDispose.mock.callCount(), 1);
  assert.deepEqual(drained, [['resident-1']]);
  assert.equal(keptChildren(sessionId).length, 0);
  assert.equal(job.cancelled, true);
  assert.equal(verifyJobFor(runId), undefined);

  // 4) 失败自动淘汰并回落新起常驻子代理
  const rebuilt = await handlePanelEndpoint('pro-tester/dispatch', { strategies: ['duplication'], sessionId, cwd: repo.root }, deps as never);
  assert.equal(rebuilt.ok, true, rebuilt.error?.message ?? '');
  const afterThird = await waitTasks(3);
  assert.equal(afterThird.tasks[2]!.childId, 'resident-2');
  assert.equal(activations.length, 2);

  promptBehavior = 'fail';
  const fallback = await handlePanelEndpoint('pro-tester/dispatch', { strategies: ['duplication'], sessionId, cwd: repo.root }, deps as never);
  assert.equal(fallback.ok, true, fallback.error?.message ?? '');
  const afterFourth = await waitTasks(4);
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1]!.childSessionId, 'resident-2');
  assert.ok(drained.some((ids) => ids.length === 1 && ids[0] === 'resident-2'), '追问失败必须先淘汰并 drain 失效常驻子代理');
  assert.equal(activations.length, 3, '淘汰后必须回落新起常驻子代理');
  assert.equal(afterFourth.tasks[3]!.childId, 'resident-3');
  assert.deepEqual(keptChildren(sessionId).map((item) => item.childId), ['resident-3']);
});

test('sc_mx0ik7p1_3：追问时停止不再起替代代理，启动时停止也回收迟到的句柄', async (t) => {
  for (const phase of ['followup', 'activation'] as const) {
    const controller = new AbortController();
    const start = t.mock.fn(async () => { throw new Error('不应启动一次性代理'); });
    const startResident = t.mock.fn(async () => {
      controller.abort();
      return { childId: 'late' };
    });
    const drain = t.mock.fn(async () => {});
    const awaitDraft = t.mock.fn(async () => undefined);
    const deps = dispatchDeps(createRun('中止常驻派发', { paths: [] }), {
      signal: controller.signal,
      subagents: { list: () => ['spawn'], start },
      reuse: {
        enabled: true,
        take: () => phase === 'followup' ? { childId: 'old' } : undefined,
        followup: async () => { controller.abort(); return { ok: false }; },
        keep: () => assert.fail('已停止的任务不得重新入册'),
        startResident, drain, awaitDraft,
      },
    });
    const task = { label: '重复代码', area: 'src', prompt: '核对', strategy: 'duplication' };
    const result = await dispatch(deps, { tasks: [task, task], concurrency: 1, wait: true });
    assert.deepEqual(result.settled.map(item => item.state), ['aborted', 'aborted']);
    assert.equal(start.mock.callCount(), 0);
    assert.equal(startResident.mock.callCount(), phase === 'activation' ? 1 : 0);
    assert.equal(drain.mock.callCount(), phase === 'activation' ? 1 : 0);
    assert.equal(awaitDraft.mock.callCount(), 0, '不能重新拿到停止后已更换的信号等待草稿');
  }
});

test('sc_mx0ik7p1_3：复用名册按 TTL 与上限自动 drain，卸载 stopAllSessions 释放全部会话句柄', async (t) => {
  const ttlSession = `e2e-ttl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const unloadSession = `e2e-unload-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const drained: string[][] = [];
  const service = {
    drainChildren: async (_parent: unknown, ids: string[]) => {
      drained.push([...ids]);
    },
  };
  const parent = fakeParent();

  t.after(async () => {
    await stopEverything(service, ttlSession, stopSession);
    await stopEverything(service, unloadSession, stopSession);
  });

  // TTL 过期与 REUSE_MAX 超限淘汰
  let fakeNow = Date.now();
  const nowMock = t.mock.method(Date, 'now', () => fakeNow);
  try {
    keepChild(ttlSession, 'probe|run:ttl|strategy:a', 'child-ttl', parent, service);
    fakeNow += REUSE_TTL_MS + 1000;
    assert.equal(takeKept(ttlSession, 'probe|run:ttl|strategy:a', service), undefined, '超过 TTL 必须返回 undefined');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(drained, [['child-ttl']], 'TTL 过期必须自动 drain 释放席位');

    for (let i = 1; i <= REUSE_MAX + 1; i += 1) {
      fakeNow += 10;
      keepChild(ttlSession, `probe|run:max|strategy:${i}`, `max-${i}`, parent, service);
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(takeKept(ttlSession, 'probe|run:max|strategy:1', service), undefined, '超出上限必须淘汰最旧常驻项');
    assert.ok(drained.some((ids) => ids.length === 1 && ids[0] === 'max-1'), '超出上限时最旧项必须被 drain');
    assert.equal(keptChildren(ttlSession).length, REUSE_MAX);
  } finally {
    nowMock.mock.restore();
  }

  // 插件卸载路径 stopAllSessions：释放一次性句柄与常驻名册
  const unloadDispose = t.mock.fn(async () => undefined);
  trackChild(unloadSession, { dispose: unloadDispose });
  keepChild(unloadSession, 'probe|run:unload|strategy:b', 'child-unload', parent, service);
  await stopAllSessions(service);
  assert.equal(unloadDispose.mock.callCount(), 1);
  assert.ok(drained.some((ids) => ids.length === 1 && ids[0] === 'child-unload'));
  assert.equal(keptChildren(unloadSession).length, 0);
  assert.equal(liveChildren(unloadSession), 0);
});
