/**
 * 端到端：**面板上点一次「跑用例」，一直到发现被升成"已验证"**——这条链路整段跑真的。
 *
 * 为什么单开一条端到端：这条路上有五处只在自己那一层成立的东西，任何一处漂了，用户体验都是
 * "点了没反应"或"跑了个寂寞"：
 *
 * 1. 面板发的 payload 键（`runCaseRequest`）与端点读的键（`RUN_CASE_KEYS`）；
 * 2. 端点 → 执行面（`deps.runCase`）的接线（真发现 f_691a3be2：客户端半边是死代码，改坏也没人红）；
 * 3. 真落盘 → 真 `node --test` → 输出归档成证据；
 * 4. 判词回填到发现上（**只有抓住现象才升级**，真发现 f_67669939）；
 * 5. 回话是窄契约（真发现 f_1e9f2de8：从前把 3MB 输出整份带回来）。
 *
 * 各层自己的单测都在（`case-run` / `panel-run-case-contract` / `panel-run-case-log`），
 * 这里只钉一件事：**它们串起来之后，用户点下去真的会发生什么**。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { runCaseRequest } from '../src/pro-tester/domain/panel-endpoints.js';
import { runFindingCase } from '../src/pro-tester/dispatch/run-case.js';
import { caseIo } from '../src/pro-tester/host/case-io.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { FAILING, makeRepo, storeWithCase } from './helpers/case-fixture.js';
import { panelDeps as deps } from './helpers/panel-deps.js';
import type { RunStore } from '../src/pro-tester/persistence/run-store.js';

/** 端点这一侧接上**真的**执行面（生产的 `caseIo`），其余依赖照面板的测试支架。 */
function wired(base: ReturnType<typeof deps>, store: RunStore, logs: { message: string; data?: Record<string, unknown> }[]) {
  return {
    ...base,
    storeFor: () => store,
    log: (message: string, data?: Record<string, unknown>) => logs.push({ message, ...(data ? { data } : {}) }),
    // 执行面接真的那一个；它内部那两行痕（开始/结束）也收到同一个口里——"点了有没有发生什么"
    // 全靠这两行（真发现 f_3fe104a4 就是这条线上级别与 id 分家）。
    runCase: (target: RunStore, runId: string, findingId: string) =>
      runFindingCase(target, runId, findingId, { io: caseIo, log: (message: string, data?: Record<string, unknown>) => logs.push({ message, ...(data ? { data } : {}) }) }),
  };
}

test('点一次「跑用例」：真跑、真归档、发现升成已验证，回话只有那几个字段', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: FAILING }, repo);
  const run = store.current()!;
  const findingId = run.findings[0]!.id;
  await store.persist();
  const logs: { message: string; data?: Record<string, unknown> }[] = [];

  const reply = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s_1', findingId), wired(deps('e2e-run-case'), store, logs) as never);
  assert.equal(reply.ok, true, reply.error?.message ?? '');

  const value = reply.value as Record<string, unknown>;
  assert.equal(value.outcome, 'caught', '断言的是正确行为，它失败就是现象还在');
  assert.notEqual(value.exitCode, 0);
  assert.equal(typeof value.evidenceId, 'string', '回话要指得到证据（面板据此展开输出）');
  assert.deepEqual(Object.keys(value).sort(), ['command', 'evidenceId', 'exitCode', 'file', 'outcome', 'reply'], '窄契约：完整输出在证据里，不在回话里');

  const after = store.current()!;
  const finding = after.findings[0]!;
  assert.equal(after.evidence.length, 1, '输出真的归档成证据了');
  assert.equal(after.evidence[0]!.source, `case:${findingId}`, '证据的来源指回这条发现');
  assert.equal(after.evidence[0]!.id, value.evidenceId, '回话里的那个 id 就是归档的那一条');
  assert.equal(finding.evidenceLevel, 'verified', '现象被抓住 → 这条发现算"已验证"');
  assert.equal(finding.case!.run!.exitCode, value.exitCode, '跑动结论落在这条发现的用例上（面板/报告都读它）');
  assert.ok(logs.some((line) => /跑用例：结束/.test(line.message) && line.data?.finding === findingId), '跑完要留一行带 finding id 的痕');
});

test('同一个发现第二次跑：照旧跑、照旧归档，但不会多出一条重复的证据（可重复点）', async () => {
  const repo = makeRepo();
  const store = storeWithCase({ code: FAILING }, repo);
  const findingId = store.current()!.findings[0]!.id;
  await store.persist();
  const logs: { message: string; data?: Record<string, unknown> }[] = [];
  const endpoint = wired(deps('e2e-run-case-twice'), store, logs);

  const first = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s_1', findingId), endpoint as never);
  const second = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s_1', findingId), endpoint as never);
  assert.equal(first.ok, true, first.error?.message ?? '');
  assert.equal(second.ok, true, second.error?.message ?? '');
  const after = store.current()!;
  assert.equal(after.evidence.length, 2, '每次真跑都该有自己的证据（照着重现的是最近那一次）');
  assert.equal(after.findings[0]!.evidenceIds.length, 2, '两条证据都挂在这条发现上');
  assert.equal(new Set(after.findings[0]!.evidenceIds).size, 2, '不许并列重复 id');
});
