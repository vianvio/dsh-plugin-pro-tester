// 日志口自己会抛（DiagLog.push 的 JSON.stringify 遇循环引用），而它就坐在消息投递的必经之路上：
// 它一抛，未提交改动给 pre-step 补的那个兜底 catch 也救不了 —— next() 不被调用，整条链被否决。
import assert from 'node:assert/strict';
import test from 'node:test';
import { installFixLoop } from '../../src/pro-tester/host/fix-loop.js';
import { createRun } from '../../src/pro-tester/persistence/mutations.js';
import { RunStore } from '../../src/pro-tester/persistence/run-store.js';
import { scratchPath } from '../../test/helpers/scratch.js';

test('日志口坏了也不许把消息投递带走：pre-step 必须照样调 next 并把决策传回', async () => {
  const run = createRun('监督', { paths: ['src'], repo: '/tmp/demo' });
  run.findings.push({ id: 'f_a', title: '第一条问题', kind: 'bug', severity: 'major', area: 'a', cause: 'c', at: 1, level: 'verified', source: 't1' } as never);
  run.fixLoop = { state: 'watching', watchingSince: 1, nudges: 0 };
  const store = new RunStore(scratchPath(`probe6-sink-${Math.random().toString(36).slice(2)}.json`));
  store.set(run);
  const handlers = new Map<string, (payload: unknown, next?: unknown) => unknown>();
  const ctx = { on: (event: string, handler: (payload: unknown, next?: unknown) => unknown) => void handlers.set(event, handler) } as never;

  installFixLoop(ctx, {
    storeFor: () => store,
    agents: () => ({ get: () => ({ id: 's-1' }) }),
    log: () => undefined,
    logWarn: () => { throw new TypeError('Converting circular structure to JSON'); },
    enabled: () => { throw new Error('开关读爆了'); },
  });

  let calls = 0;
  const decision = { kind: 'enter', messages: [] };
  // 处理器若 reject，这一句直接把异常抛给测试（那就是"消息发不出去"的现场）。
  const passed = await handlers.get('agent/pre-step')!({ agent: { id: 's-1' }, messages: [] }, () => {
    calls += 1;
    return decision;
  });
  assert.equal(calls, 1, `next 必须被调（不调 = 整条链被否决，普通聊天全瘫）。实际 next 调用 ${calls} 次`);
  assert.deepEqual(passed, decision, '决策必须原样传回');
});
