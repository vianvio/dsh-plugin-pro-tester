/**
 * 面板「跑用例」这条通道的**契约测试**（真发现 f_691a3be2 的接班人）。
 *
 * 从前这里是"拿正则到面板源码里抠字面量"（`act('pro-tester/run-case', { id: … })`）。面板改用
 * `runCaseRequest(...)` 之后正则抠不到任何东西——测试于是变成一条**永远绿的空壳**：它只证明
 * "源码里有那么一行像样的话"，键名真漂了它也不红。
 *
 * 现在打**真端点**，请求体取客户端真正发出去的那一份（`domain/panel-endpoints.ts` 的
 * `runCaseRequest`）：客户端写的键与宿主读的键（`RUN_CASE_KEYS`）从此是同一处定义，
 * "点了没反应"这条真事故当场变红。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { RUN_CASE_KEYS, runCaseRequest } from '../src/pro-tester/domain/panel-endpoints.js';
import { handlePanelEndpoint } from '../src/pro-tester/panel-rpc/router.js';
import { EMPTY_RUN } from '../src/pro-tester/domain/run.js';
import { buildScope } from '../src/pro-tester/domain/scope.js';
import { RunStore } from '../src/pro-tester/persistence/run-store.js';
import { scratchPath } from './helpers/scratch.js';

const storeWith = (name: string): RunStore => {
  const store = new RunStore(scratchPath(name));
  store.set(EMPTY_RUN('run_contract', '契约', buildScope({ cwd: '/tmp', repo: '/tmp', claim: 'x' })));
  return store;
};

test('客户端发的请求体能一路走到执行面（键名漂了按钮就哑了）', async () => {
  const store = storeWith('contract.json');
  const seen: string[] = [];
  const deps = {
    storeFor: () => store,
    subagents: undefined,
    log: () => undefined,
    runCase: async (_store: RunStore, _runId: string, findingId: string) => {
      seen.push(findingId);
      return { ok: true, exitCode: 0, outcome: 'passed' as const, reproduced: false, command: 'node --test x', evidenceId: 'ev_x', reply: 'ok' };
    },
  };

  // 面板源码发出去的就是这个构造函数的结果（它不是"测试自己编的 payload"）。
  const body = runCaseRequest('s_1', 'f_1');
  assert.equal(body[RUN_CASE_KEYS.finding], 'f_1', '发现 id 用共用的键名');
  assert.equal(body[RUN_CASE_KEYS.session], 's_1', '会话隔离靠 sessionId（storeFor 按它取 store）');

  const reply = await handlePanelEndpoint('pro-tester/run-case', body, deps as never);
  assert.equal(reply.ok, true, reply.error?.message ?? '');
  assert.deepEqual(seen, ['f_1'], '客户端那份 payload 要能一路走到执行面（键名漂了就到不了）');

  // 回执是**窄契约**：面板只认这几个字段。完整输出在证据里（`evidenceId` 指过去）——
  // 从前回执把整份输出带回来，一段 3MB 的测试日志会把面板那一屏撑爆（真发现 f_1e9f2de8）。
  const value = reply.value as Record<string, unknown>;
  assert.deepEqual(Object.keys(value).sort(), ['command', 'evidenceId', 'exitCode', 'file', 'outcome', 'reply']);
});

test('端点缺键 / 没接执行面时如实拒绝（不是静默成功）', async () => {
  const store = storeWith('contract-2.json');
  const deps = { storeFor: () => store, subagents: undefined, log: () => undefined } as never;

  const missing = await handlePanelEndpoint('pro-tester/run-case', { sessionId: 's_1' }, deps);
  assert.equal(missing.ok, false, '没给发现 id 要拒');
  assert.match(missing.error!.message, /findingId/, `报错要说清缺哪个键：${missing.error!.message}`);

  const noRunner = await handlePanelEndpoint('pro-tester/run-case', runCaseRequest('s_1', 'f_1'), deps);
  assert.equal(noRunner.ok, false, '没接执行面要拒（不是回一个空结论）');
  assert.match(noRunner.error!.message, /执行面/);
});
