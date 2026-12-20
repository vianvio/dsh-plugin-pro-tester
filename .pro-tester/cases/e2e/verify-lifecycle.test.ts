// @purpose 端到端场景 sc_verify 与 sc_mx0ik7p1_2：发现记录 → 四种「跑用例」结果与边界/重复执行/证据回填 → 派复核与真实停止防续派 → tester_resolve 归宿与移除/恢复闭环
// @scenario sc_mx0ik7p1_2
// @scenario sc_verify
// @command node --import tsx --test --test-timeout=30000 '.pro-tester/cases/e2e/verify-lifecycle.test.ts'
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../../../test/helpers/scratch.js';
import { RunStore } from '../../../src/pro-tester/persistence/run-store.js';
import { goodTesterTools } from '../../../src/pro-tester/tools/index.js';
import { handlePanelEndpoint } from '../../../src/pro-tester/panel-rpc/router.js';
import { runFindingCase } from '../../../src/pro-tester/dispatch/run-case.js';
import { CHECK_BATCH } from '../../../src/pro-tester/dispatch/verify.js';
import { DEFAULT_CONCURRENCY } from '../../../src/pro-tester/dispatch/provider.js';
import { cancelVerifyJob, verifyJobFor } from '../../../src/pro-tester/dispatch/verify-jobs.js';
import { caseIo } from '../../../src/pro-tester/host/case-io.js';
import { stopEverything } from '../../../src/pro-tester/host/panel-wiring.js';
import { liveChildren, signalFor, stopSession, trackChild } from '../../../src/pro-tester/host/run-control.js';
import { reportFileIo } from '../../../src/pro-tester/host/report-io.js';
import { scratchPath } from '../../../test/helpers/scratch.js';
import { execCtx } from '../../../test/helpers/exec-ctx.js';
import { checkPayload, fakeParent, fakeSubagents } from '../../../test/helpers/subagents.js';
import { testWebRecipe } from '../../../test/helpers/web-recipe.js';
import { caseDeps, FAILING, makeRepo, storeWithCase, type LogLine } from '../../../test/helpers/case-fixture.js';
import { panelDeps } from '../../../test/helpers/panel-deps.js';
import { resolveCheckRequest, runCaseRequest } from '../../../src/pro-tester/domain/panel-endpoints.js';
import { fixedChecks, fixTargets, verifyTargets } from '../../../src/pro-tester/domain/checklist.js';
import type { SubagentSeam } from '../../../src/pro-tester/dispatch/seam.js';

test('sc_verify：记录发现 → 跑用例抓住现象升 verified → 复核确认 fixed → 移除与恢复清单', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'e2e-verify-'));
  writeFileSync(join(repo, 'package.json'), '{"name":"verify-demo","type":"module"}\n');
  const store = new RunStore(scratchPath(`e2e-verify-${Date.now()}.json`));
  const fake = fakeSubagents((req) => {
    const m = /(f_[a-f0-9]+)/.exec(req.prompt);
    return { structured: checkPayload(m?.[1] ?? 'f_1', 'fixed') };
  });
  const tools = new Map(
    goodTesterTools({
      storeFor: () => store,
      subagents: () => fake.seam,
      webRecipe: testWebRecipe,
      reportFile: reportFileIo,
      runCase: (s, rid, fid) => runFindingCase(s, rid, fid, { io: caseIo, log: () => undefined }),
      log: () => undefined,
      logWarn: () => undefined,
    }).map((t) => [t.name, t]),
  );
  const runTool = async (name: string, args: unknown) => JSON.parse(String(await tools.get(name)!.execute(args, execCtx())));

  await runTool('tester_run', { title: '复核闭环', repo, paths: ['.'] });
  const recorded = (await runTool('tester_finding', {
    title: '边界值算反',
    kind: 'bug',
    severity: 'major',
    area: 'calc',
    cause: 'calc.ts:1 返回值符号取反',
    case: { code: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('抓住符号取反', () => { assert.equal(-1, 1); });\n" },
  })) as { id: string; evidenceLevel: string };
  assert.equal(recorded.evidenceLevel, 'static');

  const panelDepsObj = {
    storeFor: () => store,
    subagents: fake.seam,
    resolveParent: () => fakeParent(),
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    runCase: (s: RunStore, rid: string, fid: string) => runFindingCase(s, rid, fid, { io: caseIo, log: () => undefined }),
    log: () => undefined,
    logWarn: () => undefined,
    cwd: repo,
  };

  // 跑用例：断言失败 → caught → 等级升 verified
  const ran = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest(undefined, recorded.id), panelDepsObj as never);
  assert.equal(ran.ok, true, ran.error?.message ?? '');
  assert.equal((ran.value as { outcome: string }).outcome, 'caught');
  assert.equal(store.current()!.findings[0]!.evidenceLevel, 'verified');

  // 派复核：写回 fixed
  const verified = await handlePanelEndpoint('pro-tester/verify', { ids: [recorded.id] }, panelDepsObj as never);
  assert.equal(verified.ok, true);
  for (let i = 0; i < 60; i++) {
    if (store.current()!.checklist?.results?.[recorded.id]?.status === 'fixed') break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(store.current()!.checklist?.results?.[recorded.id]?.status, 'fixed');

  // 移除与恢复只动清单，不动 findings
  const dismissed = await handlePanelEndpoint('pro-tester/dismiss', { ids: [recorded.id] }, panelDepsObj as never);
  assert.equal(dismissed.ok, true);
  assert.equal(store.current()!.findings.length, 1);
  assert.deepEqual(store.current()!.checklist?.dismissed, [recorded.id]);
  await handlePanelEndpoint('pro-tester/dismiss', { ids: [recorded.id], undo: true }, panelDepsObj as never);
  assert.deepEqual(store.current()!.checklist?.dismissed, []);
});

test('sc_verify：tester_resolve 写回 wontfix/manual 归宿后可被状态工具与详情端点准确读取', async () => {
  const store = new RunStore(scratchPath(`e2e-resolve-${Date.now()}.json`));
  const tools = new Map(
    goodTesterTools({
      storeFor: () => store,
      subagents: () => undefined,
      webRecipe: testWebRecipe,
      reportFile: reportFileIo,
      log: () => undefined,
    }).map((t) => [t.name, t]),
  );
  const runTool = async (name: string, args: unknown) => JSON.parse(String(await tools.get(name)!.execute(args, execCtx())));
  await runTool('tester_run', { title: '归宿读回' });
  const f1 = (await runTool('tester_finding', { title: '保留设计', kind: 'risk', severity: 'minor', area: 'a', cause: 'a.ts:1', command: 'pwd', output: '/tmp' })) as { id: string };
  const f2 = (await runTool('tester_finding', { title: '待拍板', kind: 'architecture', severity: 'major', area: 'b', cause: 'b.ts:2', command: 'pwd', output: '/tmp' })) as { id: string };
  await runTool('tester_resolve', {
    outcomes: [
      { id: f1.id, status: 'wontfix', note: '按设计保留' },
      { id: f2.id, status: 'manual', note: '请确认 b.ts:2 边界' },
    ],
  });
  const status = (await runTool('tester_status', {})) as { checklist: { wontfix: number; manual: number; open: number } };
  assert.equal(status.checklist.wontfix, 1);
  assert.equal(status.checklist.manual, 1);
  assert.equal(status.checklist.open, 0);

  // 面板人工裁决闭环：需人工确认 -> 确认要修（重新进入修复与校验队列）-> 已解决 -> 重新打开
  const deps = {
    storeFor: () => store,
    subagents: undefined,
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    log: () => undefined,
  };
  assert.equal(fixTargets(store.current()!).length, 0, 'manual/wontfix 均不在修复队列');
  const toFix = await handlePanelEndpoint('pro-tester/resolve', resolveCheckRequest(undefined, f2.id, 'unfixed', '人工确认要修：补齐边界校验'), deps as never);
  assert.equal(toFix.ok, true, toFix.error?.message ?? '');
  assert.equal(fixTargets(store.current()!).map((item) => item.finding.id).join(','), f2.id);
  assert.equal(verifyTargets(store.current()!).map((item) => item.finding.id).join(','), f2.id);
  const report = await handlePanelEndpoint('pro-tester/report', {}, deps as never);
  assert.match((report.value as { report: string }).report, /人工确认要修：补齐边界校验/);

  const toFixed = await handlePanelEndpoint('pro-tester/resolve', resolveCheckRequest(undefined, f2.id, 'fixed'), deps as never);
  assert.equal(toFixed.ok, true);
  assert.equal(fixedChecks(store.current()!).map((item) => item.finding.id).join(','), f2.id);

  const reopened = await handlePanelEndpoint('pro-tester/resolve', resolveCheckRequest(undefined, f1.id, 'open'), deps as never);
  assert.equal(reopened.ok, true);
  assert.equal(store.current()!.checklist?.results?.[f1.id], undefined);
});

test('sc_verify：复核批次运行中由 pro-tester/stop 真实取消作业、中止子代理并阻止续派', async (t) => {
  const sessionId = `e2e-verify-stop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const store = new RunStore(scratchPath(`${sessionId}.json`));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started: { label: string; signal: AbortSignal; result: Promise<unknown> }[] = [];
  const disposed: string[] = [];
  let abortedStartCalls = 0;
  let runId = '';
  t.after(async () => {
    release();
    if (runId) cancelVerifyJob(runId);
    await stopEverything(undefined, sessionId, stopSession);
  });

  const seam: SubagentSeam = {
    list: () => ['spawn'],
    start: async (_provider, req) => {
      const parent = req.parent as { options?: unknown; session?: unknown } | undefined;
      assert.ok(parent?.options !== undefined && parent?.session !== undefined, '真驱动需要活的父代理');
      if (req.signal.aborted) {
        abortedStartCalls += 1;
        throw Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' });
      }
      const label = String(req.label ?? '');
      const prompt = String((req.prompt?.[0] as { text?: unknown } | undefined)?.text ?? '');
      const id = `${label}-${started.length + 1}`;
      const result = gate.then(() =>
        req.signal.aborted ? { stopReason: 'aborted' } : { stopReason: 'completed', structured: checkPayload(prompt, 'unfixed') },
      );
      started.push({ label, signal: req.signal, result });
      return {
        id,
        result,
        dispose: async () => {
          disposed.push(id);
        },
      };
    },
  };

  const tools = new Map(
    goodTesterTools({
      storeFor: () => store,
      subagents: () => seam,
      webRecipe: testWebRecipe,
      reportFile: reportFileIo,
      log: () => undefined,
      logWarn: () => undefined,
    }).map((tool) => [tool.name, tool]),
  );
  const runTool = async (name: string, args: unknown) => JSON.parse(String(await tools.get(name)!.execute(args, execCtx({ sessionId }))));

  await runTool('tester_run', { title: '复核停止真实取消' });
  await store.load();
  runId = store.current()!.id;
  for (let i = 1; i <= CHECK_BATCH + 1; i += 1) {
    await runTool('tester_finding', {
      title: `待复核问题-${i}`,
      kind: 'bug',
      severity: 'major',
      area: `mod-${i}`,
      cause: `mod-${i}.ts:${i}`,
      command: 'echo ok',
      output: 'ok',
    });
  }

  const deps = {
    storeFor: () => store,
    subagents: seam,
    resolveParent: () => ({ ...fakeParent(), session: { id: sessionId, header: { delegationDepth: 0 } } }),
    webRecipe: testWebRecipe,
    reportFile: reportFileIo,
    signalFor,
    trackChild,
    stopSession: (id?: string) => stopEverything(undefined, id, stopSession),
    log: () => undefined,
    logWarn: () => undefined,
  };

  // 先确认确实派出了活跃复核作业，且首批占满 CHECK_BATCH、仍有 1 条待续派
  const startedVerify = await handlePanelEndpoint('pro-tester/verify', { sessionId }, deps as never);
  assert.equal(startedVerify.ok, true, startedVerify.error?.message ?? '');
  assert.deepEqual(
    startedVerify.value,
    { dispatched: CHECK_BATCH, remaining: 1, alreadyRunning: false },
  );
  const job = verifyJobFor(runId);
  assert.ok(job, '停止前必须存在活跃的复核轮次槽位');
  assert.equal(Boolean(job.cancelled), false);
  assert.equal(job.launched, 1);
  // 等首批并发槽位全部登记完毕（dispatch 默认并发 DEFAULT_CONCURRENCY=4，其余 2 条留在队列中）
  for (let i = 0; i < 40 && liveChildren(sessionId) < DEFAULT_CONCURRENCY; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(started.length, DEFAULT_CONCURRENCY);
  assert.equal(liveChildren(sessionId), DEFAULT_CONCURRENCY);
  assert.equal(started.every((item) => !item.signal.aborted), true);

  // 调用真实 stopEverything：取消复核槽位、中止共享信号、dispose 全部在飞子代理、任务落 aborted
  const stopped = await handlePanelEndpoint('pro-tester/stop', { sessionId }, deps as never);
  assert.equal(stopped.ok, true, stopped.error?.message ?? '');
  assert.deepEqual(stopped.value, { stopped: CHECK_BATCH, children: DEFAULT_CONCURRENCY, errors: [] });
  assert.equal(job.cancelled, true, '活跃复核作业必须被标记为 cancelled');
  assert.equal(verifyJobFor(runId), undefined, '停止后复核槽位必须释放');
  assert.equal(started.every((item) => item.signal.aborted), true, '在飞复核信号必须被中止');
  assert.equal(signalFor(sessionId).aborted, false, '停止后必须换上新的会话取消信号');
  assert.equal(disposed.length, DEFAULT_CONCURRENCY, '每个在飞子代理句柄都必须显式 dispose');
  assert.equal(liveChildren(sessionId), 0);

  await store.load();
  const afterStop = store.current()!;
  assert.equal(afterStop.tasks.length, CHECK_BATCH);
  assert.ok(afterStop.tasks.every((task) => task.state === 'aborted' && /停止/.test(task.error ?? '')));

  // 放行被暂停的首批子代理后等待续派窗口，确认旧 continuation 安静退出、不续派第二批
  release();
  await Promise.allSettled(started.map((item) => item.result));
  await new Promise((resolve) => setTimeout(resolve, 60));
  await store.load();
  const finalRun = store.current()!;
  assert.equal(abortedStartCalls, 0, '已中止信号下不得再启动排队任务');
  assert.equal(started.length, DEFAULT_CONCURRENCY, '取消后不得续派第二批或启动队列中的任务');
  assert.equal(finalRun.tasks.length, CHECK_BATCH);
  assert.ok(
    finalRun.tasks.every((task) => task.state === 'aborted' && /停止/.test(task.error ?? '')),
    '已中止的排队与在飞任务最终均应保持 aborted 且保留停止原因',
  );
  assert.equal(finalRun.events.filter((event) => event.message.startsWith('复核分批：')).length, 1);
  assert.equal(finalRun.events.some((event) => event.message.startsWith('复核派发结束：')), false);
});

test('sc_mx0ik7p1_2：跑用例覆盖四种结果、窄契约、重复执行、边界拦截、环境隔离与证据回填', async (t) => {
  const prevSecret = process.env.DSH_TEST_SECRET_TOKEN;
  process.env.DSH_TEST_SECRET_TOKEN = 'leak-sentinel';
  t.after(() => {
    if (prevSecret === undefined) delete process.env.DSH_TEST_SECRET_TOKEN;
    else process.env.DSH_TEST_SECRET_TOKEN = prevSecret;
  });

  const envCheckedPass = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('受控环境不泄漏宿主密钥且断言通过', () => { assert.equal(process.env.DSH_TEST_SECRET_TOKEN, undefined); assert.equal(1 + 1, 2); });\n";

  for (const expected of ['caught', 'passed', 'timeout', 'not-run'] as const) {
    const repo = makeRepo();
    t.after(() => rmSync(repo, { recursive: true, force: true }));
    const store = storeWithCase({ code: expected === 'caught' ? FAILING : envCheckedPass }, repo);
    await store.persist();
    const runId = store.current()!.id;
    const findingId = store.current()!.findings[0]!.id;
    const logs: LogLine[] = [];
    const seenArgv: { bin: string; args: string[] }[] = [];
    const executor = caseDeps(logs);
    if (expected === 'timeout' || expected === 'not-run') {
      executor.io = {
        ...executor.io,
        runArgv: async (bin, args) => {
          seenArgv.push({ bin, args });
          return {
            started: expected === 'timeout',
            timedOut: expected === 'timeout',
            exitCode: expected === 'timeout' ? 124 : 127,
            output: expected === 'timeout' ? 'hung before kill' : 'spawn node ENOENT',
          };
        },
      };
    }

    const base = panelDeps(`e2e-case-${expected}`);
    const deps = {
      ...base,
      storeFor: () => store,
      cwd: repo,
      log: (message: string, data?: Record<string, unknown>) => logs.push({ message, ...(data ? { data } : {}) }),
      runCase: (target: RunStore, rid: string, fid: string) => runFindingCase(target, rid, fid, executor),
    };

    const res = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s_case', findingId), deps as never);
    assert.equal(res.ok, true, res.error?.message ?? '');
    const reply = res.value as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(reply).sort(),
      ['command', 'evidenceId', 'exitCode', 'file', 'outcome', 'reply'],
      '回话必须保持窄契约，完整输出仅在证据中保存',
    );
    assert.equal(reply.outcome, expected);
    assert.match(String(reply.command), /--test-timeout=30000/);
    assert.ok(String(reply.command).includes(`.pro-tester/tmp/${runId}/`), `默认落点应位于 .pro-tester/tmp/${runId}/`);
    if (expected === 'timeout' || expected === 'not-run') {
      assert.equal(seenArgv.length, 1);
      assert.ok(seenArgv[0]!.args.includes('--test-timeout=30000'));
      assert.ok(seenArgv[0]!.args.some((arg) => arg.includes(`.pro-tester/tmp/${runId}/`)));
    }

    const after = store.current()!;
    const recorded = after.findings[0]!;
    assert.equal(after.evidence.length, 1);
    assert.equal(after.evidence[0]!.id, reply.evidenceId);
    assert.equal(after.evidence[0]!.source, `case:${findingId}`);
    assert.equal(recorded.case?.run?.outcome, expected);
    assert.equal(recorded.case?.run?.evidenceId, reply.evidenceId);
    assert.deepEqual(recorded.evidenceIds, [reply.evidenceId]);
    assert.equal(recorded.evidenceLevel, expected === 'caught' ? 'verified' : 'static', '只有断言失败（caught）才能升级为 verified');
    assert.equal(recorded.evidenceStrength, expected === 'caught' ? 'reproduced' : 'static');
    if (expected === 'timeout') assert.match(after.evidence[0]!.output, /超时/);
    assert.ok(logs.some((line) => /跑用例：结束/.test(line.message) && line.data?.finding === findingId && line.data?.outcome === expected));

    // 同一发现再次真跑：每次生成独立证据，evidenceIds 不出现重复 id
    if (expected === 'caught') {
      const second = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s_case', findingId), deps as never);
      assert.equal(second.ok, true, second.error?.message ?? '');
      const secondReply = second.value as Record<string, unknown>;
      const updated = store.current()!;
      assert.equal(updated.evidence.length, 2);
      assert.equal(updated.findings[0]!.evidenceIds.length, 2);
      assert.equal(new Set(updated.findings[0]!.evidenceIds).size, 2);
      assert.equal(updated.findings[0]!.case?.run?.evidenceId, secondReply.evidenceId);
    }
  }

  // 边界拦截：target 含路径穿越时拒绝落盘与归档，并留 warn 痕
  const sandbox = mkdtempSync(join(tmpdir(), 'e2e-case-bound-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const boundRepo = join(sandbox, 'repo');
  mkdirSync(boundRepo);
  writeFileSync(join(boundRepo, 'package.json'), '{"name":"bound","private":true}\n');
  const escapedStore = storeWithCase({ code: FAILING, target: '../escape.test.mjs' }, boundRepo);
  await escapedStore.persist();
  const escapedId = escapedStore.current()!.findings[0]!.id;
  const warns: LogLine[] = [];
  const boundBase = panelDeps('e2e-case-bound');
  const boundRes = await handlePanelEndpoint(
    'pro-tester/run-case',
    runCaseRequest('s_bound', escapedId),
    {
      ...boundBase,
      storeFor: () => escapedStore,
      cwd: boundRepo,
      logWarn: (message: string, data?: Record<string, unknown>) => warns.push({ message, ...(data ? { data } : {}) }),
      runCase: (target: RunStore, rid: string, fid: string) =>
        runFindingCase(target, rid, fid, { io: caseIo, logWarn: (message, data) => warns.push({ message, ...(data ? { data } : {}) }) }),
    } as never,
  );
  assert.equal(boundRes.ok, false);
  assert.match(boundRes.error?.message ?? '', /路径穿越|越界|不安全/);
  assert.equal(existsSync(join(sandbox, 'escape.test.mjs')), false);
  assert.equal(escapedStore.current()!.evidence.length, 0);
  assert.ok(warns.length >= 1, '边界拒绝必须记录 warn 痕');
});
